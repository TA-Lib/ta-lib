/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */


/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  CC       Claude Code
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  101926 MF,CC  First version.
 */

package io.github.talib;

/**
 * Rule rB8 past the guard: a body's {@code INTERNAL_ERROR} reaches the caller as
 * a {@link TALibStateException} carrying the code, from the batch and the
 * streaming tier. No shipped guard is reachable, so this calls the mappers both
 * tiers throw through.
 */
public final class InternalFailureTest {
    public static void main(String[] args) {
        RuntimeException[] thrown = {
            Core.failure("SMA", RetCode.INTERNAL_ERROR),
            Core.streamFailure("SMA", RetCode.INTERNAL_ERROR),
        };
        int failures = 0;
        for (RuntimeException e : thrown) {
            if (!(e instanceof TALibStateException s) || s.retCode() != RetCode.INTERNAL_ERROR) {
                System.out.println("  FAIL: an internal error is " + e.getClass().getName());
                failures++;
            }
        }
        if (failures > 0) {
            System.out.println("InternalFailureTest: " + failures + " FAILED");
            System.exit(1);
        }
        System.out.println("InternalFailureTest: OK");
    }
}
