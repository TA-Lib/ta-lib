/* Included ahead of every source of ta_regtest_unfused: C as it computes where
 * nothing fuses. The lane kernels fuse in intrinsics, so they are off too. */
#ifndef TA_UNFUSED_H
#define TA_UNFUSED_H

#include <math.h>
#include "ta_lanes.h"

#undef TA_LANES
#define TA_LANES 0
#define fma(a, b, c) ((a) * (b) + (c))

#endif
