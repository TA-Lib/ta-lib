/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

#ifndef TA_ERROR_NUMBER_H
#define TA_ERROR_NUMBER_H

/* All possible failure should have a unique number different than zero. */
typedef enum
{
  TA_TEST_PASS = 0,

  /* Error code for test in ta_regtest.c */
  TA_REGTEST_BAD_USER_PARAM           =  1,
  TA_REGTEST_ADDDATASOURCE_FAILED     =  2,
  TA_REGTEST_HISTORYALLOC_FAILED      =  3,
  TA_REGTEST_HISTORYFREE_FAILED       =  4,
  TA_REGTEST_HISTORYALLOC_0           =  5,
  TA_REGTEST_HISTORYALLOC_1           =  6,
  TA_REGTEST_HISTORYALLOC_2           =  7,
  TA_REGTEST_HISTORYALLOC_3           =  8,
  TA_REGTEST_HISTORYALLOC_4           =  9,
  TA_REGTEST_HISTORYALLOC_5           = 10,
  TA_REGTEST_HISTORYALLOC_6           = 11,
  TA_REGTEST_HISTORYALLOC_7           = 12,
  TA_REGTEST_HISTORYALLOC_8           = 13,
  TA_REGTEST_HISTORYALLOC_9           = 14,
  TA_REGTEST_HISTORYALLOC_10          = 15,
  TA_REGTEST_HISTORYALLOC_11          = 16,
  TA_REGTEST_HISTORYALLOC_12          = 17,
  TA_REGTEST_HISTORYALLOC_13          = 18,
  TA_REGTEST_HISTORYALLOC_14          = 19,
  TA_REGTEST_HISTORYALLOC_15          = 20,
  TA_REGTEST_HISTORYALLOC_16          = 21,
  TA_REGTEST_HISTORYALLOC_17          = 22,
  TA_REGTEST_HISTORYALLOC_18          = 23,
  TA_REGTEST_HISTORYALLOC_19          = 24,
  TA_REGTEST_ADDDSOURCE_FAILED        = 25,
  TA_REGTEST_OPTIMIZATION_REF_ERROR   = 26,

  /* Error code for test in test_util.c */
  TA_TESTUTIL_INIT_FAILED             = 101,
  TA_TESTUTIL_SET_FATAL_ERROR_FAILED  = 102,
  TA_TESTUTIL_UDBASE_ALLOC_FAILED     = 103,
  TA_TESTUTIL_UDBASE_FREE_FAILED      = 104,
  TA_TESTUTIL_SHUTDOWN_FAILED         = 105,

  TA_TESTUTIL_TFRR_BAD_PARAM            = 120,
  TA_TESTUTIL_TFRR_BAD_RETCODE          = 121,
  TA_TESTUTIL_TFRR_BAD_CALCULATION      = 122,
  TA_TESTUTIL_TFRR_BAD_BEGIDX           = 123,
  TA_TESTUTIL_TFRR_BAD_OUTNBELEMENT     = 124,

  TA_TEST_TFRR_BAD_OVERLAP_OR_NAN       = 125,
  TA_TEST_TFRR_INPUT_HAS_BEEN_MODIFIED  = 126,
  TA_TEST_TFRR_CHECK_SAME_CONTENT       = 127,
  TA_TEST_TFRR_OVERLAP_OR_NAN_0         = 128,
  TA_TEST_TFRR_OVERLAP_OR_NAN_1         = 129,
  TA_TEST_TFRR_OVERLAP_OR_NAN_2         = 130,
  TA_TEST_TFRR_OVERLAP_OR_NAN_3         = 131,
  TA_TEST_TFRR_OVERLAP_OR_NAN_4         = 132,
  TA_TEST_TFRR_OVERLAP_OR_NAN_5         = 133,
  TA_TEST_TFRR_OVERLAP_OR_NAN_8         = 136,
  TA_TEST_TFRR_OVERLAP_OR_NAN_9         = 137,
  TA_TEST_TFRR_SETUNSTABLE_PERIOD_FAIL  = 138,
  TA_TEST_TFRR_NB_ELEMENT_OUT_OF_RANGE  = 139,
  TA_TEST_TFRR_BAD_MA_TYPE              = 140,
  TA_TEST_TFFR_BAD_MA_LOOKBACK          = 141,

  TA_TESTUTIL_DRT_REF_FAILED            = 150,
  TA_TESTUTIL_DRT_ALLOC_ERR             = 151,
  TA_TESTUTIL_DRT_RETCODE_ERR           = 152,
  TA_TESTUTIL_DRT_BAD_SUFFIX            = 153,
  TA_TESTUTIL_DRT_BAD_PREFIX            = 154,
  TA_TESTUTIL_DRT_MISSING_DATA          = 155,
  TA_TESTUTIL_DRT_BAD_OUTNBLEMENT       = 156,
  TA_TESTUTIL_DRT_BAD_OUTBEGIDX         = 157,
  TA_TESTUTIL_DRT_LOOKBACK_TOO_HIGH     = 158,
  TA_TESTUTIL_DRT_LOOKBACK_INCORRECT    = 159,
  TA_TESTUTIL_DRT_REF_OUTPUT_INCORRECT  = 160,
  TA_TESTUTIL_DRT_DATA_DIFF             = 161,
  TA_TESTUTIL_DRT_DATA_DIFF_INT         = 162,
  TA_TESTUTIL_DRT_OUT_OF_BOUND_OUT      = 163,
  TA_TESTUTIL_DRT_OUT_OF_BOUND_OUT_INT  = 164,
  TA_TESTUTIL_DRT_STABILITY_MISMATCH    = 165,
  TA_TESTUTIL_DRT_NO_COMPARISON         = 166,

  /* Error code for test in test_period.c */
  TA_PERIOD_HISTORYALLOC_FAILED               = 200,
  TA_PERIOD_NBBAR_INCORRECT                   = 201,
  TA_PERIOD_PRICE_INCORRECT                   = 202,
  TA_PERIOD_OPENINTEREST_INCORRECT            = 203,
  TA_PERIOD_TIMESTAMP_YEAR_INCORRECT          = 204,
  TA_PERIOD_TIMESTAMP_MONTH_INCORRECT         = 205,
  TA_PERIOD_TIMESTAMP_DAY_INCORRECT           = 206,
  TA_PERIOD_HISTORYFREE_FAILED                = 207,
  TA_PERIOD_DELTA_WEEKDAY_FAILED              = 208,
  TA_PERIOD_DELTA_WEEKDAY_FAILED_1            = 209,
  TA_PERIOD_END_OF_PERIOD_ADD_FAILED          = 210,
  TA_PERIOD_END_OF_PERIOD_HISTORY_FAILED      = 211,
  TA_PERIOD_END_OF_PERIOD_CONSOLIDATED_FAILED = 212,
  TA_PERIOD_END_OF_PERIOD_WRONG_HISTORY       = 213,
  TA_PERIOD_HISTORYCOMPARE_FAILED             = 214,

  /* Error code for test in test_ascii.c */
  TA_TESTASCII_UNEXPECTED_RETCODE       = 301,
  TA_TESTASCII_FOREACHSYMBOL_FAILED     = 302,
  TA_TESTASCII_SEARCHININDEX_FAILED     = 303,
  TA_TESTASCII_CANTFIND_CATSYM_IN_INDEX = 304,
  TA_TESTASCII_SAMPLING_FILE_NOT_FOUND  = 305,
  TA_TESTASCII_CATTABLE_ALLOC_ERROR     = 306,
  TA_TESTASCII_SYMTABLE_ALLOC_ERROR     = 307,
  TA_TESTASCII_CATTABLE_FREE_ERROR      = 308,
  TA_TESTASCII_SYMTABLE_FREE_ERROR      = 309,
  TA_TESTASCII_EQV_HISTORYALLOC         = 310,
  TA_TESTASCII_EQV_DIFF_HISTORY_PTR     = 311,
  TA_TESTASCII_HISTORYFREE_FAILED       = 312,
  TA_TESTASCII_EQV_DIFF_NBBARS          = 313,
  TA_TESTASCII_EQV_DIFF_PERIOD          = 314,
  TA_TESTASCII_EQV_DIFF_VALUE           = 315,
  TA_TESTASCII_UDBASEFREE_FAILED        = 316,
  TA_TESTASCII_EQV_BAD_FILENAME         = 317,
  TA_TESTASCII_EQV_ADDDATASOURCE        = 318,
  TA_TESTASCII_EQV_BAD_FIELD_ID         = 319,
  TA_TESTASCII_REFHISTORYFREE_FAILED    = 320,
  TA_TESTASCII_EQV_DIFF_DATA            = 321,
  TA_TESTASCII_CATSYM_NOT_FOUND         = 322,

  /* Error code for test in test_yahoo.c */
  TA_YAHOO_ADDDATASOURCE_USA_FAILED     = 330,
  TA_YAHOO_HISTORYALLOC_1_FAILED        = 331,
  TA_YAHOO_HISTORYALLOC_2_FAILED        = 332,
  TA_YAHOO_HISTORYALLOC_3_FAILED        = 333,
  TA_YAHOO_HISTORYFREE_FAILED           = 334,
  TA_YAHOO_VALUE_1_FAILED               = 335,
  TA_YAHOO_VALUE_2_FAILED               = 336,
  TA_YAHOO_VALUE_3_FAILED               = 337,
  TA_YAHOO_FIELD_MISSING_1              = 338,
  TA_YAHOO_FIELD_MISSING_2              = 339,
  TA_YAHOO_FIELD_MISSING_3              = 340,
  TA_YAHOO_CRS_HISTORYALLOC_FAILED      = 341,
  TA_YAHOO_CRS_NBBARSBAD                = 342,
  TA_YAHOO_CRS_PRICEBARBAD              = 343,
  TA_YAHOO_ADDDATASOURCE_CAN_FAILED     = 344,
  TA_YAHOO_ADDDATASOURCE_KPN_AS_FAILED  = 345,
  TA_YAHOO_HISTORYALLOC_KPN_AS_FAILED   = 346,

  /* Error code for test in test_pm.c */
  TA_PM_EMPTY_TA_TRADE_LOG_TESTS_0      = 400,
  TA_PM_EMPTY_TA_TRADE_LOG_TESTS_1      = 401,
  TA_PM_EMPTY_TA_TRADE_LOG_TESTS_2      = 402,
  TA_PM_EMPTY_TA_TRADE_LOG_TESTS_3      = 403,
  TA_PM_EMPTY_TA_TRADE_LOG_TESTS_4      = 404,
  TA_PM_EMPTY_TA_TRADELOGFREE_FAILED    = 405,
  TA_PM_ERR_INVALID_KEY_TYPE            = 406,
  TA_PM_TRADELOGADD_ONE_TRADE_FAILED    = 407,
  TA_PM_TRADELOGFREE_ONE_TRADE_FAILED   = 408,
  TA_PM_2TRADETST_BAD_TRADE_TYPE        = 409,
  TA_PM_2TRADETST_TRADELOGADD_1         = 410,
  TA_PM_2TRADETST_TRADELOGADD_2         = 411,
  TA_PM_2TRADETST_PMALLOC_FAILED        = 412,
  TA_PM_2TRADETST_PMADDTRADELOG_FAILED  = 413,
  TA_PM_2TRADETST_PMFREE_FAILED         = 414,
  TA_PM_CHECKVALUE_FAILED_0             = 415,
  TA_PM_CHECKVALUE_FAILED_1             = 416,
  TA_PM_CHECKVALUE_FAILED_2             = 417,
  TA_PM_CHECKVALUE_FAILED_3             = 418,
  TA_PM_CHECKVALUE_FAILED_4             = 419,
  TA_PM_CHECKVALUE_FAILED_5             = 420,
  TA_PM_CHECKVALUE_FAILED_6             = 421,
  TA_PM_CHECKVALUE_FAILED_7             = 422,
  TA_PM_CHECKVALUE_FAILED_8             = 423,
  TA_PM_CHECKVALUE_FAILED_9             = 424,
  TA_PM_CHECKVALUE_FAILED_10            = 425,
  TA_PM_ERR_CHECK_NO_HANG_1             = 426,
  TA_PM_ERR_CHECK_NO_HANG_2             = 427,
  TA_PM_ERR_CHECK_NO_HANG_3             = 428,
  TA_PM_ERR_CHECK_NO_HANG_4             = 429,
  TA_PM_ERR_CHECK_NO_HANG_5             = 430,
  TA_PM_ERR_CHECK_NO_HANG_6             = 431,
  TA_PM_TRADELOGADD_ONE_TRADE_FAILED_1  = 432,
  TA_PM_TRADELOGADD_ONE_TRADE_FAILED_2  = 433,
  TA_PM_TRADELOGADD_ONE_TRADE_FAILED_3  = 434,
  TA_PM_UNKNOWN_TRANSACTION_TYPE        = 435,
  TA_PM_REPORT_ALLOC_FAILED             = 436,
  TA_PM_TEST_VALUE_ID_FAILED_0          = 437,
  TA_PM_TEST_VALUE_ID_FAILED_1          = 438,
  TA_PM_TEST_VALUE_ID_FAILED_2          = 439,
  TA_PM_TEST_VALUE_ID_FAILED_3          = 440,
  TA_PM_TEST_VALUE_ID_FAILED_4          = 441,
  TA_PM_TEST_VALUE_ID_FAILED_5          = 442,
  TA_PM_TEST_VALUE_ID_FAILED_6          = 443,
  TA_PM_TEST_VALUE_ID_FAILED_7          = 444,
  TA_PM_TEST_VALUE_ID_FAILED_8          = 445,
  TA_PM_TEST_VALUE_ID_FAILED_9          = 446,
  TA_PM_VALUE_TO_FILE_FAILED            = 447,
  TA_PM_TEST_ARRAY_ID_FAILED_0          = 448,
  TA_PM_TEST_ARRAY_ID_FAILED_1          = 449,
  TA_PM_TEST_ARRAY_ID_FAILED_2          = 450,
  TA_PM_TEST_ARRAY_ID_FAILED_3          = 451,
  TA_PM_TEST_ARRAY_ID_FAILED_4          = 452,
  TA_PM_TEST_ARRAY_ID_FAILED_5          = 453,
  TA_PM_TEST_ARRAY_ID_FAILED_6          = 454,
  TA_PM_TEST_ARRAY_ID_FAILED_7          = 455,
  TA_PM_TEST_ARRAY_ID_FAILED_8          = 456,
  TA_PM_TEST_ARRAY_ID_FAILED_9          = 457,
  TA_PM_TEST_ARRAY_WITH_INVALID_DATE    = 458,

  /* Error code related to call to ta_abstract */
  TA_ABS_TST_FAIL_GETFUNCHANDLE         = 600,
  TA_ABS_TST_FAIL_GETFUNCINFO           = 601,
  TA_ABS_TST_FAIL_PARAMHOLDERALLOC      = 602,
  TA_ABS_TST_FAIL_PARAMHOLDERFREE       = 603,
  TA_ABS_TST_FAIL_PARAMREALPTR          = 604,
  TA_ABS_TST_FAIL_OPTINPUTPARAMINTEGER  = 605,
  TA_ABS_TST_FAIL_SETOUTPUTPARAMREALPTR = 606,
  TA_ABS_TST_FAIL_CALLFUNC              = 607,
  TA_ABS_TST_FAIL_GETLOOKBACK_CALL_1    = 608,
  TA_ABS_TST_FAIL_GETLOOKBACK_CALL_2    = 609,
  TA_ABS_TST_FAIL_GETLOOKBACK_1         = 610,
  TA_ABS_TST_FAIL_GETLOOKBACK_2         = 611,
  TA_ABS_TST_FAIL_CALLFUNC_1            = 612,
  TA_ABS_TST_FAIL_CALLFUNC_2            = 613,
  TA_ABS_TST_FAIL_CALLFUNC_3            = 614,
  TA_ABS_TST_FAIL_CALLFUNC_4            = 615,
  TA_ABS_TST_FAIL_INVALID_OUTPUT        = 616,
  TA_ABS_TST_FAIL_STARTEND_ZERO         = 617,
  TA_ABS_TST_FAIL_FUNCTION_DESC_SMALL   = 618,
  TA_ABS_TST_FAIL_FUNCTION_DESC_LARGE   = 619,
  TA_ABS_TST_FAIL_OUTPUT_ALIAS          = 620,
  TA_ABS_TST_FAIL_INPLACE_ALIAS         = 621,
  TA_ABS_TST_FAIL_INPLACE_ALIAS_VACUOUS = 622,
  TA_ABS_TST_FAIL_HOLDER_CONTRACT       = 623,
  TA_ABS_TST_FAIL_HOLDER_CONTRACT_VACUOUS = 624,
  TA_ABS_TST_FAIL_INDEX_RANGE           = 625,
  TA_ABS_TST_FAIL_HOLDER_NOT_REUSABLE   = 626,
  TA_ABS_TST_FAIL_NAME_CASE_FOLD        = 627,
  TA_ABS_TST_FAIL_DISPLAY_SHIFT         = 628,
  TA_ABS_TST_FAIL_DISPLAY_SHIFT_VACUOUS = 629,
  TA_ABS_TST_FAIL_OUTPUT_ALIAS_VACUOUS  = 630,
  TA_ABS_TST_FAIL_REJECTED_CALL         = 631,
  TA_ABS_TST_FAIL_REJECTED_CALL_VACUOUS = 632,
  TA_ABS_TST_FAIL_LOOKBACK_SETTINGS         = 633,
  TA_ABS_TST_FAIL_LOOKBACK_SETTINGS_VACUOUS = 634,
  TA_ABS_TST_FAIL_FIRST_BAR                 = 635,
  TA_ABS_TST_FAIL_FIRST_BAR_VACUOUS         = 636,
  TA_ABS_TST_FAIL_POSITIVE_INPUT_VACUOUS    = 637,
  TA_ABS_TST_FAIL_POSITIVE_INPUT_FLAG       = 638,

  /* Error code related to internal tests. */
  TA_INTERNAL_CIRC_BUFF_FAIL_0      = 700,
  TA_INTERNAL_CIRC_BUFF_FAIL_1      = 701,
  TA_INTERNAL_CIRC_BUFF_FAIL_2      = 702,
  TA_INTERNAL_CIRC_BUFF_FAIL_3      = 703,
  TA_INTERNAL_CIRC_BUFF_FAIL_4      = 704,
  TA_INTERNAL_CIRC_BUFF_FAIL_5      = 705,
  TA_INTERNAL_CIRC_BUFF_FAIL_6      = 706,
  TA_INTERNAL_FATAL_TST_FAIL        = 707,
  TA_INTERNAL_ASSERT_TST_FAIL       = 708,
  TA_INTERNAL_TIMESTAMP_TEST_FAILED = 709,
  TA_INTERNAL_PSEUDORANDOM_UINT32   = 710,
  TA_INTERNAL_PSEUDORANDOM_DOUBLE   = 711,
  TA_INTERNAL_APPEND_FAIL_0         = 712,
  TA_INTERNAL_APPEND_FAIL_1         = 713,
  TA_INTERNAL_APPEND_FAIL_2         = 714,
  TA_INTERNAL_APPEND_FAIL_3         = 715,
  TA_INTERNAL_APPEND_FAIL_4         = 716,
  TA_INTERNAL_APPEND_FAIL_5         = 717,
  TA_INTERNAL_APPEND_FAIL_6         = 718,
  TA_INTERNAL_APPEND_FAIL_7         = 719,
  TA_INTERNAL_APPEND_FAIL_8         = 720,
  TA_INTERNAL_APPEND_VACUOUS        = 721,
  TA_INTERNAL_UNST_BOUND_FAIL_0     = 722,
  TA_INTERNAL_UNST_BOUND_FAIL_1     = 723,
  TA_INTERNAL_UNST_BOUND_FAIL_2     = 724,
  TA_INTERNAL_UNST_BOUND_FAIL_3     = 725,
  TA_INTERNAL_ENUM_CONTRACT_FAIL_0  = 726,
  TA_INTERNAL_ENUM_CONTRACT_FAIL_1  = 727,
  TA_INTERNAL_ENUM_CONTRACT_FAIL_2  = 728,
  TA_INTERNAL_ENUM_CONTRACT_FAIL_3  = 729,
  TA_INTERNAL_UNST_VALUE_FAIL       = 730,
  TA_INTERNAL_CANDLE_BOUND_FAIL_0   = 731,
  TA_INTERNAL_CANDLE_BOUND_FAIL_1   = 732,
  TA_INTERNAL_CANDLE_BOUND_FAIL_2   = 733,
  TA_INTERNAL_CANDLE_BOUND_FAIL_3   = 734,
  TA_INTERNAL_CANDLE_BOUND_FAIL_4   = 735,
  TA_INTERNAL_CANDLE_VACUOUS        = 736,
  TA_INTERNAL_COMPAT_NOOP_FAIL_0    = 737,
  TA_INTERNAL_COMPAT_NOOP_FAIL_1    = 738,
  TA_INTERNAL_COMPAT_NOOP_FAIL_2    = 739,
  TA_INTERNAL_INIT_RESET_FAIL       = 740,
  TA_INTERNAL_EMAV_SETTER_FAIL_0    = 741,
  TA_INTERNAL_EMAV_SETTER_FAIL_1    = 742,
  TA_INTERNAL_EMAV_SETTER_FAIL_2    = 743,

  /* Error code related to CSI data source tests. */
  TA_CSI_ADDDATASOURCE_FAILED    = 800,
  TA_CSI_HISTORYALLOC_1_FAILED   = 801,
  TA_CSI_VALUE_1_FAILED          = 802,
  TA_CSI_FIELD_MISSING_1         = 803,
  TA_CSI_HISTORYFREE_FAILED      = 804,
  TA_CSI_HISTORYALLOC_3_FAILED   = 805,
  TA_CSI_CRS_HISTORYALLOC_FAILED = 806,
  TA_CSI_CRS_NBBARSBAD           = 807,
  TA_CSI_CRS_PRICEBARBAD         = 808,
  TA_CSI_HISTORYALLOC_4_FAILED   = 809,
  TA_CSI_HISTORYALLOC_5_FAILED   = 810, 

  /* Error code related to test_candlestick */
  TA_TSTCDL_GETFUNCHANDLE_FAIL   = 900,
  TA_TSTCDL_PARAMHOLDERALLOC_FAIL= 901,
  TA_TSTCDL_NBINPUT_WRONG        = 902,
  TA_TSTCDL_INPUT_TYPE_WRONG     = 903,
  TA_TSTCDL_INPUT_FLAG_WRONG     = 904,
  TA_TSTCDL_NBOUTPUT_WRONG       = 905,
  TA_TSTCDL_OUTPUT_TYPE_WRONG    = 906,
  TA_TSTCDL_CALLFUNC_FAIL        = 907,
  TA_TSTCDL_GETLOOKBACK_FAIL     = 908,
  TA_TSTCDL_PARAMHOLDERFREE_FAIL = 909,
  TA_TSTCDL_PREDICATE_MISMATCH   = 910,
  TA_TSTCDL_PREDICATE_VACUOUS    = 911,
  TA_TSTCDL_COVERAGE_SHRANK      = 912,
   
  /* Error code related to test_merge */
  TA_TSTMERGE_AC_ADDFAILED_1          = 1000,
  TA_TSTMERGE_AC_ADDFAILED_2          = 1001,
  TA_TSTMERGE_AC_HISTALLOC_1          = 1002,
  TA_TSTMERGE_AC_HISTFREE_1           = 1003,
  TA_TSTMERGE_ASCII_ADDFAILED_1       = 1004,
  TA_TSTMERGE_ASCII_ADDFAILED_2       = 1005,
  TA_TSTMERGE_ASCII_ADDFAILED_3       = 1006,
  TA_TSTMERGE_ASCII_ADDFAILED_4       = 1007,
  TA_TSTMERGE_ASCII_HISTALLOC         = 1008,
  TA_TSTMERGE_ASCII_HISTFREE          = 1009,
  TA_TSTMERGE_ASCII_BAD_PATTERN_1     = 1010,
  TA_TSTMERGE_ASCII_BAD_PATTERN_2     = 1011,
  TA_TSTMERGE_ASCII_BAD_PATTERN_3     = 1012,
  TA_TSTMERGE_ASCII_BAD_PATTERN_VOL   = 1013,
  TA_TSTMERGE_ASCII_BAD_PATTERN_OI    = 1014,
  TA_TSTMERGE_ASCII_BAD_PATTERN_OPEN  = 1015,
  TA_TSTMERGE_ASCII_BAD_PATTERN_LOW   = 1016,
  TA_TSTMERGE_ASCII_BAD_PATTERN_HIGH  = 1017,
  TA_TSTMERGE_ASCII_BAD_PATTERN_CLOSE = 1018,
  TA_TSTMERGE_ASCII_BAD_PATTERN_TS    = 1019,  

  /* Error code related to codegen verification tests. */
  TA_CODEGEN_PIPE_OPEN_FAILED        = 1100,
  TA_CODEGEN_PIPE_FORK_FAILED        = 1101,
  TA_CODEGEN_PIPE_WRITE_FAILED       = 1102,
  TA_CODEGEN_PIPE_READ_FAILED        = 1103,
  TA_CODEGEN_PIPE_READ_TIMEOUT       = 1104,
  TA_CODEGEN_RETCODE_MISMATCH        = 1105,
  TA_CODEGEN_BEGIDX_MISMATCH         = 1106,
  TA_CODEGEN_NBELEMENT_MISMATCH      = 1107,
  TA_CODEGEN_OUTPUT_MISMATCH         = 1108,
  TA_CODEGEN_JSON_PARSE_FAILED       = 1109,
  TA_CODEGEN_ALLOC_FAILED            = 1110,
  TA_CODEGEN_STREAM_MISMATCH         = 1111,
  TA_CODEGEN_PIPE_SERVER_NOT_FOUND   = 1112,
  TA_CODEGEN_SUBSET_GATE_UNAVAILABLE = 1113,
  TA_CODEGEN_SWEEP_VACUOUS           = 1114,
  TA_CODEGEN_RANGE_VACUOUS           = 1115,
  TA_CODEGEN_GENCODE_DIGEST_SKEW     = 1116,
  TA_CODEGEN_GENCODE_DIGEST_VACUOUS  = 1117,
  TA_CODEGEN_OUTPUT_ARITY_EXCEEDS_CAP = 1118,
  TA_CODEGEN_RIDE_MISMATCH           = 1119,
  TA_CODEGEN_RIDE_VACUOUS            = 1120,
  TA_CODEGEN_TIER_SERIES_TOO_SHORT   = 1121,
  TA_CODEGEN_RUNTIME_INFO            = 1122,
  TA_CODEGEN_ENGINE_FALL_THROUGH     = 1123,

  /* Abstract codegen test errors */
  TA_ABSTRACT_LOOKBACK_MISMATCH      = 1200,
  TA_ABSTRACT_FOR_EACH_MISMATCH      = 1201,
  TA_ABSTRACT_CALL_MISMATCH          = 1202,
  TA_ABSTRACT_SERVER_ERROR           = 1203,
  TA_ABSTRACT_DISPLAY_SHIFT_MISMATCH = 1204,

  /* Server verify errors (server_verify.c) */
  TA_SV_RETCODE_MISMATCH             = 1300,
  TA_SV_BEGIDX_MISMATCH              = 1301,
  TA_SV_NBELEMENT_MISMATCH           = 1302,
  TA_SV_OUTPUT_MISMATCH              = 1303,
  TA_SV_LOOKBACK_PARITY_MISMATCH     = 1304,  /* issue #256: one server's own
                                                  lookback tier disagrees with its
                                                  own batch tier */
  TA_SV_LOOKBACK_VALUE_MISMATCH      = 1305,  /* a server's lookback is not the
                                                  C library's under the same settings */

  /* Single-precision (TA_S_) vector-arithmetic overflow guard (PR #33) */
  TA_S_OVERFLOW_BAD_RETCODE          = 1400,
  TA_S_OVERFLOW_NOT_FINITE           = 1401,
  TA_S_OVERFLOW_WRONG_VALUE          = 1402,

  /* MFI epsilon-vs-zero misclassification (issue #107) */
  TA_MFI_EPSILON_ISSUE107_BAD_RETCODE = 1500,
  TA_MFI_EPSILON_ISSUE107_BAD_RANGE   = 1501,
  TA_MFI_EPSILON_ISSUE107_WRONG_VALUE = 1502,

  /* STOCH/STOCHF divide-by-near-zero blowup (issue #107 / STOCHRSI) */
  TA_STOCH_EPSILON_ISSUE107_BAD_RETCODE = 1510,
  TA_STOCH_EPSILON_ISSUE107_BAD_RANGE   = 1511,
  TA_STOCH_EPSILON_ISSUE107_WRONG_VALUE = 1512,

  /* Cross-language boolean-builtin (IS_ZERO family) parity */
  TA_PREDICATE_PARITY_CALL_FAILED  = 1520,
  TA_PREDICATE_PARITY_MISMATCH     = 1521,

  /* Cross-language set_unstable_period wildcard (#144) */
  TA_UNSTABLE_WILDCARD_CALL_FAILED = 1530,
  TA_UNSTABLE_WILDCARD_MISMATCH    = 1531,
  TA_UNSTABLE_WILDCARD_VACUOUS     = 1532,
  TA_UNSTABLE_BOUND_CEILING        = 1533,
  TA_UNSTABLE_BOUND_NOT_REJECTED   = 1534,
  TA_UNSTABLE_BOUND_WROTE_ANYWAY   = 1535,

  /* Cross-language TA_INDEX_MAX bound (#180) */
  TA_INDEX_RANGE_XLANG_CALL_FAILED = 1540,
  TA_INDEX_RANGE_XLANG_MISMATCH    = 1541,

  /* Cross-language absent MA-type field: the function's own default */
  TA_ABSENT_MATYPE_CALL_FAILED     = 1545,
  TA_ABSENT_MATYPE_MISMATCH        = 1546,
  TA_ABSENT_MATYPE_VACUOUS         = 1547,

  /* Rolling extremum block scan vs a naive window scan (issue #147). */
  TA_REGTEST_ROLLING_EXTREMUM_CALL    = 1550,
  TA_REGTEST_ROLLING_EXTREMUM_BEGIDX  = 1551,
  TA_REGTEST_ROLLING_EXTREMUM_NBELEM  = 1552,
  TA_REGTEST_ROLLING_EXTREMUM_VALUE   = 1553,
  TA_REGTEST_ROLLING_EXTREMUM_INPLACE = 1554,
  TA_REGTEST_ROLLING_EXTREMUM_VACUOUS = 1555,

  /* Frozen v0.6.4 reference values (issue #188). */
  TA_REGTEST_LEGACY_UNKNOWN_FUNC     = 1560,
  TA_REGTEST_LEGACY_PARAM_MISMATCH   = 1561,
  TA_REGTEST_LEGACY_TOO_MANY_OUTPUTS = 1562,
  TA_REGTEST_LEGACY_ALLOC_FAILED     = 1563,
  TA_REGTEST_LEGACY_BAD_RETCODE      = 1564,
  TA_REGTEST_LEGACY_BAD_SHAPE        = 1565,
  TA_REGTEST_LEGACY_BAD_SAMPLE       = 1566,
  TA_REGTEST_LEGACY_BAD_VALUE        = 1567,
  TA_REGTEST_LEGACY_DEAD_TOL         = 1568,
  TA_REGTEST_LEGACY_BAD_HISTORY      = 1569,
  TA_REGTEST_LEGACY_VACUOUS          = 1570,

  /* Candlestick settings matrix, C-side and cross-language (#215/#216). */
  TA_CDLSET_SETTING_REJECTED         = 1580,
  TA_CDLSET_CALL_FAILED              = 1581,
  TA_CDLSET_RESTORE_FAILED           = 1582,
  TA_CDLSET_XLANG_MISMATCH           = 1583,
  TA_CDLSET_VACUOUS_NO_MOVE          = 1584,
  TA_CDLSET_VACUOUS_NO_SYNC          = 1585,
  TA_CDLSET_NOT_RESTORED             = 1586,
  TA_CDL_VALUE_SET_FAIL              = 1587,
  TA_CDL_VALUE_SET_VACUOUS           = 1588,

  /* Streaming non-finite input rejection (the boundary contract). */
  TA_STREAM_FINITE_BAR_ACCEPTED      = 1591,
  TA_STREAM_FINITE_STATE_MOVED       = 1592,
  TA_STREAM_FINITE_PARAM_ACCEPTED    = 1593,
  TA_STREAM_FINITE_SETUP_FAILED      = 1594,
  TA_STREAM_FINITE_VACUOUS           = 1595,

  /* Streaming short-history rejection (rule rS7 / TA_INSUFFICIENT_HISTORY). */
  TA_STREAM_SHORT_HISTORY_WRONG_CODE = 1596,
  TA_STREAM_SHORT_HISTORY_ACCEPTED   = 1597,
  TA_STREAM_SHORT_HISTORY_CONTROL    = 1598,
  TA_STREAM_SHORT_HISTORY_VACUOUS    = 1599,

  /* An entry of the --function= list matched nothing the run could select. */
  TA_REGTEST_FILTER_MATCHED_NOTHING  = 1600,

  /* Streaming empty-history rejection (rule rS7 / TA_INSUFFICIENT_HISTORY). */
  TA_STREAM_EMPTY_HISTORY_WRONG_CODE = 1607,
  TA_STREAM_EMPTY_HISTORY_VACUOUS    = 1608,

  /* DIV's documented zero-divisor result (issue #249). */
  TA_DIVZERO_BAD_RETCODE             = 1610,
  TA_DIVZERO_BAD_SHAPE               = 1611,
  TA_DIVZERO_BAD_VALUE               = 1612,
  TA_DIVZERO_FLAG_MISSING            = 1613,
  TA_DIVZERO_VACUOUS                 = 1614,

  /* Quote-unit (power-of-two rescale) invariance, corpus-wide (#253). */
  TA_QUOTE_UNIT_NOT_INVARIANT        = 1620,
  TA_QUOTE_UNIT_NO_DEGREE            = 1621,
  TA_QUOTE_UNIT_SHAPE_MOVED          = 1622,
  TA_QUOTE_UNIT_CALL_FAILED          = 1623,
  TA_QUOTE_UNIT_OUT_OF_RANGE         = 1624,
  TA_QUOTE_UNIT_VACUOUS              = 1625,

  /* Batch tier rule rB4: a required argument was not supplied. */
  TA_BATCH_ARG_WRONG_CODE            = 1630,
  TA_BATCH_ARG_CONTROL               = 1631,
  TA_BATCH_ARG_VACUOUS               = 1632,

  /* Rule rU3, stated absolutely: what ONE rejected Update costs. Driving two
   * handles off one feed and comparing them is symmetric, so it is blind to any
   * change that moves both; these ids belong to the leg that demands the
   * numbers outright. */
  TA_STREAM_ADVANCE_NOT_REJECTED     = 1640,
  TA_STREAM_ADVANCE_WRONG_COUNT      = 1641,
  TA_STREAM_ADVANCE_VALUE_MOVED      = 1642,
  TA_STREAM_ADVANCE_NO_VALUE         = 1643,
  TA_STREAM_ADVANCE_PEEK_MOVED       = 1644,
  TA_STREAM_ADVANCE_NOT_RESUMED      = 1645,
  TA_STREAM_ADVANCE_SETUP_FAILED     = 1646,
  TA_STREAM_ADVANCE_VACUOUS          = 1647,
  TA_STREAM_ADVANCE_VALUE_NOT_HELD   = 1648,

  /* Coverage counters no other check pins. These groups report nothing on
   * success, so a count that reached zero is the only remaining way they can
   * run without comparing anything. */
  TA_MFI_VACUOUS             = 1650,
  TA_CMOU_VACUOUS            = 1651,
  TA_MAVP_VACUOUS            = 1652,
  TA_UNSTABLE_MAP_INCOMPLETE = 1653,
  TA_DONCHIAN_ORACLE_VACUOUS = 1654,
  TA_RMA_ORACLE_VACUOUS      = 1655,
  TA_ZLEMA_VACUOUS           = 1656,
  TA_VHF_VACUOUS             = 1657,
  TA_FOSC_VACUOUS            = 1658,
  TA_ADR_VACUOUS             = 1659,
  TA_PVT_VACUOUS             = 1660,
  TA_RVOL_VACUOUS            = 1661,
  TA_CVI_VACUOUS             = 1662,
  TA_MASSI_VACUOUS           = 1663,
  TA_DPO_VACUOUS             = 1664,
  TA_PERCENTRANK_VACUOUS     = 1665,
  TA_PERCENTILE_VACUOUS      = 1666,
  TA_TSI_VACUOUS             = 1670,
  TA_KDJ_VACUOUS             = 1671,
  TA_FRACTAL_VACUOUS         = 1675,
  TA_RVI_VACUOUS             = 1676,
  TA_RVIR_VACUOUS            = 1677,
  TA_HA_VACUOUS              = 1678,
  TA_KURTOSIS_VACUOUS        = 1679,

  /* A rejected Open/OpenAndFill and the caller's output buffer (#389). */
  TA_OPEN_CONTRACT_WROTE             = 1680,
  TA_OPEN_CONTRACT_VACUOUS           = 1682,

  /* (#432) MEDIAN legs that ran while comparing nothing. */
  TA_MEDIAN_VACUOUS                  = 1683,

  /* (#430) CTI legs that ran while comparing nothing. */
  TA_CTI_VACUOUS                     = 1684,

  /* (#445) MAVP's streaming period bank against its batch. */
  TA_MAVP_STREAM_CALL_FAILED         = 1685,
  TA_MAVP_STREAM_MISMATCH            = 1686,
  TA_MAVP_STREAM_VACUOUS             = 1687,

  /* (#464) FRAMA legs that ran while comparing nothing. */
  TA_FRAMA_VACUOUS                   = 1688,

  /* (#471) MCGD legs that ran while comparing nothing. */
  TA_MCGD_VACUOUS                    = 1689,

  /* (#469) CHOP/CHOPTR legs that ran while comparing nothing. */
  TA_CHOP_VACUOUS                    = 1690,

  /* (#474) VIDYA legs that ran while comparing nothing. */
  TA_VIDYA_VACUOUS                   = 1691,

  /* (#475) ALMA legs that ran while comparing nothing. */
  TA_ALMA_VACUOUS                    = 1692,

  /* (#478) STC legs that ran while comparing nothing. */
  TA_STC_VACUOUS                     = 1693,

  /* (#486) Swiss Army Knife legs that ran while comparing nothing. */
  TA_SWAK_VACUOUS                    = 1694,

  /* One code for every suite that routes a fixed vector through server_verify
   * (#427), because it reports one failure and the message names the leg.
   * server_verify answers TA_TEST_PASS when it cannot build the request, so a
   * comparison count that did not advance is the only witness. */
  TA_SV_ROUTED_VACUOUS               = 1700,

  /* Stream handle calls given a NULL handle or out-pointer. */
  TA_STREAM_NULL_CLOSE_FAILED        = 1701,
  TA_STREAM_NULL_NOT_REJECTED        = 1702,
  TA_STREAM_NULL_WROTE               = 1703,
  TA_STREAM_NULL_ORIGINAL_MOVED      = 1704,
  TA_STREAM_NULL_SETUP_FAILED        = 1705,
  TA_STREAM_NULL_VACUOUS             = 1706,

  /* A function with no stream, or one missing from the stream table. */
  TA_OPEN_CONTRACT_NOT_STREAMING     = 1707,

  /* Raising an unstable period: lookback growth and the values that remain. */
  TA_UNSTABLE_SHIFT_FAIL             = 1708,
  TA_UNSTABLE_SHIFT_VACUOUS          = 1709,

  /* A call that was rejected wrote *outBegIdx or *outNBElement. */
  TA_REJECTED_CALL_WROTE_RANGE       = 1710,

  /* The metadata ride: a call's output against its function's metadata. */
  TA_META_RIDE_MISMATCH              = 1711,
  TA_META_RIDE_VACUOUS               = 1712,
  TA_META_RIDE_UNREACHED             = 1713,

  /* (#501) What MININDEX, MAXINDEX and MINMAXINDEX write, against the input. */
  TA_REGTEST_INDEX_CALL              = 1714,
  TA_REGTEST_INDEX_OUTSIDE_WINDOW    = 1715,
  TA_REGTEST_INDEX_NOT_EXTREMUM      = 1716,
  TA_REGTEST_INDEX_DISAGREE          = 1717,
  TA_REGTEST_INDEX_VACUOUS           = 1718,
  TA_REGTEST_INDEX_NOT_NEWEST        = 1719,

  /* The Auto levels of the unstable period: counts and two-start agreement. */
  TA_AUTO_STABILIZATION_FAIL                = 1720,
  TA_AUTO_STABILIZATION_VACUOUS             = 1721,

  /* (#540) Transcendental outputs against their committed values. */
  TA_TRANSCENDENTAL_REF_FAIL         = 1722,
  TA_TRANSCENDENTAL_REF_VACUOUS      = 1723,

  /* rB7 and rB8: a failed allocation and an internal error reach the caller. */
  TA_REGTEST_ALLOC_FAIL_NOT_REPORTED = 1724,
  TA_REGTEST_INTERNAL_ERROR_NOT_REPORTED = 1726,

  /* The zero-pick macros against the ternary they stand for. */
  TA_REGTEST_ZERO_PICK_BITS    = 1727,
  TA_REGTEST_ZERO_PICK_VACUOUS = 1728,

  /* (#569) SKEW legs that ran while comparing nothing. */
  TA_SKEW_VACUOUS              = 1729,

  /* (#571) SHARPE legs that ran while comparing nothing. */
  TA_SHARPE_VACUOUS            = 1730,

  /* (#572) SORTINO legs that ran while comparing nothing. */
  TA_SORTINO_VACUOUS           = 1731,

  /* ADR's running sum no longer leaves the drift the metadata ride's slack is held to. */
  TA_ADR_DRIFT                 = 1732,

  /* After a spike, VORTEX's / ULTOSC's running sums went below zero or did not
   * come back to the window's fresh sums. */
  TA_VORTEX_CANCEL             = 1733,
  TA_ULTOSC_CANCEL             = 1734,

  /* (#609) SSF legs that ran while comparing nothing. */
  TA_SSF_VACUOUS               = 1735,

  /* (#622) TA_SetEMAVariation across functions, test_ema_variation.c. */
  TA_EMAV_SCOPE                = 1736,
  TA_EMAV_SHAPE                = 1737,
  TA_EMAV_INDEPENDENCE         = 1738,
  TA_EMAV_IDENTITY             = 1739,
  TA_EMAV_GOLDEN               = 1740,
  TA_EMAV_VACUOUS              = 1741,

  /* The sign sweep failed. */
  TA_META_RIDE_SWEEP           = 1742,

  /* The sign probes, test_abstract.c. */
  TA_SIGN_PROBE                = 1743,
  TA_SIGN_PROBE_VACUOUS        = 1744,

  /* (#687) HV legs that ran while comparing nothing. */
  TA_HV_VACUOUS                = 1745,

  /* (#742) The spike gate, test_spike.c. */
  TA_SPIKE_BOUND               = 1746,
  TA_SPIKE_VACUOUS             = 1747,
  TA_SPIKE_SETUP               = 1748,
  /* test_rebuild.c: a row that no longer reaches its second re-anchor, and a
   * re-anchor bar that differs from a call re-anchoring on it. */
  TA_REBUILD_REACH             = 1749,
  TA_REBUILD_FIRE              = 1750,
  /* (#690) An SMA output before a re-sum already met the fresh-sum bound. */
  TA_SMA_RESUM_VACUOUS         = 1751,
  /* (#690) MAVP's SMA re-sum leg compared too few values. */
  TA_MAVP_RESUM_VACUOUS        = 1752,
  /* (#690) test_rebuild.c, the copies of TA_SMA's total: the batch ends before
   * a total's second re-sum, the stream replay before it, a TA_SMA leg
   * of a composition cannot tell a missing re-sum, or a copy differs from its
   * composition. */
  TA_REBUILD_RESUM_REACH       = 1753,
  TA_REBUILD_RESUM_RIDE        = 1754,
  TA_REBUILD_RESUM_MOVED       = 1755,
  TA_REBUILD_RESUM_IDENTITY    = 1756,
  /* (#690) An SMA stream opened on a re-sum count differs from the batch, or
   * MAVP's bank was replayed by no server or short of a second re-sum. */
  TA_SMA_RESUM_OPEN            = 1757,
  TA_MAVP_RESUM_RIDE           = 1758,
  /* (#690) A server did not open its stream legs on the re-sum count it was
   * asked for: SMA, AC, MAVP. */
  TA_SMA_RESUM_OPEN_RIDE       = 1759,
  TA_AC_RESUM_OPEN_RIDE        = 1760,
  TA_MAVP_RESUM_OPEN_RIDE      = 1761,
  /* (#690) An SMA stream that counted two bars by Advance differs from the
   * batch, or a server did not call Advance where it was asked: SMA, MA, AC,
   * MAVP. */
  TA_SMA_RESUM_ADVANCE         = 1762,
  TA_SMA_RESUM_ADVANCE_RIDE    = 1763,
  TA_MA_RESUM_ADVANCE_RIDE     = 1764,
  TA_AC_RESUM_ADVANCE_RIDE     = 1765,
  TA_MAVP_RESUM_ADVANCE_RIDE   = 1766,
  /* (#690) test_rebuild.c: a server did not open its stream legs
   * mid-interval; MAVP's series too short for an open it asks for. */
  TA_REBUILD_RESUM_MID_RIDE    = 1767,
  TA_MAVP_RESUM_OPEN_REACH     = 1768,
  /* (#690) A server did not Peek before each Update it was asked to. */
  TA_RIDE_PEEK_VACUOUS         = 1769,
  /* (#748) test_lanes.c: a long call differs from the same call bar by bar, in
   * its range or in a value; or too few functions were compared. */
  TA_LANES_RANGE               = 1770,
  TA_LANES_BITS                = 1771,
  TA_LANES_VACUOUS             = 1772,

  /* Error code related to bug fix documentented on SourceForge. */
  TA_TEST_FAIL_BUG1359452_1  = 2000,
  TA_TEST_FAIL_BUG1359452_2  = 2001,
  TA_TEST_FAIL_BUG1359452_3  = 2003,
  TA_TEST_FAIL_BUG1359452_4  = 2004,
  TA_TEST_FAIL_BUG1359452_5  = 2005,

  TA_LAST_VALID_ERROR = 0xFFFF
} ErrorNumber;
#endif
