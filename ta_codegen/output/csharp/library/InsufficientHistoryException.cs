/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

/* Hand-written library scaffolding; ta_codegen never opens this file. */

using System;

namespace TALib;

/// <summary>A stream could not be opened because the history given is shorter
/// than the indicator needs to produce its first value.</summary>
/// <remarks>
/// <para>An indicator consumes a number of leading bars — its <em>lookback</em>
/// — before it can produce anything, so opening a stream needs at least
/// <c>lookback + 1</c> bars. This is the one routine, data-dependent way an
/// open fails, which is why it has its own type: it is catchable separately
/// from the programming errors (a parameter out of range, two outputs sharing
/// one array), which arrive as a <see cref="TALibArgumentException"/>. It stays an
/// <see cref="ArgumentException"/> by inheritance, so an existing <c>catch</c>
/// keeps working, and it reports <see cref="RetCode.InsufficientHistory"/>
/// through <see cref="ITALibFailure.RetCode"/>.</para>
/// <para>It is knowable in advance: query the matching <c>*Lookback</c> method
/// and feed one more bar than it returns.</para>
/// <para>Deliberately not serializable. Stream handles are not serializable
/// either — the sanctioned checkpoint story is to retain the history and
/// re-open, which is bit-identical by contract — and adding the legacy
/// <c>SerializationInfo</c> constructor here would be an obsolete API
/// (SYSLIB0051) that this project builds as an error.</para>
/// </remarks>
public sealed class InsufficientHistoryException : TALibArgumentException
{
    internal InsufficientHistoryException(string message)
        : base(message, RetCode.InsufficientHistory)
    {
    }

    internal InsufficientHistoryException(string message, string paramName)
        : base(message, paramName, RetCode.InsufficientHistory)
    {
    }
}
