# TA-Lib

TA-Lib implements the standard technical analysis algorithms used across the
industry since 2001, and is often the reference other libraries test their
results against.

[![release](https://img.shields.io/github/v/release/TA-Lib/ta-lib?color=brightgreen)](https://github.com/TA-Lib/ta-lib/releases)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/TA-Lib/ta-lib/badge)](https://scorecard.dev/viewer/?uri=github.com/TA-Lib/ta-lib)
[![Discord chat](https://img.shields.io/discord/1038616996062953554.svg?logo=discord&style=flat-square)](https://discord.gg/Erb6SwsVbH)

[![main nightly tests](https://github.com/TA-Lib/ta-lib/actions/workflows/main-nightly-tests.yml/badge.svg)](https://github.com/TA-Lib/ta-lib/actions/workflows/main-nightly-tests.yml)
[![dev nightly tests](https://github.com/TA-Lib/ta-lib/actions/workflows/dev-nightly-tests.yml/badge.svg)](https://github.com/TA-Lib/ta-lib/actions/workflows/dev-nightly-tests.yml)

[![OpenSSF Best Practices](https://www.bestpractices.dev/projects/16945/badge)](https://www.bestpractices.dev/projects/16945)

## Features

<table>
<tr>
<td width="50%" valign="top">

**200+ indicators**<br>
ADX, MACD, RSI, Stochastic, Bollinger Bands and more, plus candlestick pattern
recognition. [See the complete list](https://ta-lib.org/functions/).

</td>
<td width="50%" valign="top">

**Batch and streaming**<br>
Compute a whole array, or update one bar at a time without recomputing the
history. [Streaming API](https://ta-lib.org/api/stream/).

</td>
</tr>
<tr>
<td width="50%" valign="top">

**Native in six languages**<br>
[C/C++](https://ta-lib.org/api/), [Java](https://ta-lib.org/api/java/),
[C#](https://ta-lib.org/api/csharp/), [Rust](https://ta-lib.org/api/rust/),
[TypeScript](https://ta-lib.org/api/typescript/) and [Go](https://ta-lib.org/api/go/).
Wrappers for Python, R, and [more](https://ta-lib.org/install/#wrappers).

</td>
<td width="50%" valign="top">

**Made for integration**<br>
Glue-code friendly. Function metadata drives your UI, parameter range,
automation and generated bindings.
[Abstract API](https://ta-lib.org/api/abstract/).

</td>
</tr>
</table>

- No third-party dependencies.
- All native implementations are generated from one source and tested against
  the C reference.

## Install

| Docs | Official Packages |
|---|---|
| [C/C++](https://ta-lib.org/api/) | `brew install ta-lib`, `vcpkg install talib`, or [installers and packages](https://ta-lib.org/install/c/) |
| [Java](https://ta-lib.org/api/java/) | `io.github.ta-lib:ta-lib` ([Maven Central](https://central.sonatype.com/artifact/io.github.ta-lib/ta-lib)) |
| [C#](https://ta-lib.org/api/csharp/) | `dotnet add package TA-Lib` ([NuGet](https://www.nuget.org/packages/TA-Lib)) |
| [Rust](https://ta-lib.org/api/rust/) | `cargo add ta-lib` ([crates.io](https://crates.io/crates/ta-lib)) |
| [TypeScript](https://ta-lib.org/api/typescript/) | `npm install ta-lib` ([npm](https://www.npmjs.com/package/ta-lib)) |
| [Go](https://ta-lib.org/api/go/) | `go get ta-lib.github.io/go` ([pkg.go.dev](https://pkg.go.dev/ta-lib.github.io/go)) |
| [Python](https://github.com/TA-Lib/ta-lib-python) | `pip install TA-Lib` ([PyPI](https://pypi.org/project/TA-Lib/)), a wrapper of this library |

Community wrappers: [R, Ruby, PHP and more](https://ta-lib.org/install/#wrappers).

## Example

A 30-bar simple moving average, over an array and then on a live feed.

<details>
<summary>C/C++</summary>

```c
#include <ta_libc.h>

TA_Initialize();

/* Batch: out[0] is the value at bar outBegIdx. */
int outBegIdx, outNBElement;
TA_SMA( 0, n - 1, close, 30, &outBegIdx, &outNBElement, out );

/* Streaming: open on history, then one call per bar. */
TA_SMA_Stream *s;
double sma;
TA_SMA_Open( &s, close, n, 30, &sma );
TA_SMA_Update( s, newClose, &sma );     /* a bar closed */
TA_SMA_Peek( s, formingClose, &sma );   /* bar still forming; state unchanged */
TA_SMA_Close( s );
```

[API](https://ta-lib.org/api/) · [Streaming](https://ta-lib.org/api/stream/)

</details>

<details>
<summary>Rust</summary>

```rust
use ta_lib::Core;

let core = Core::new();

// Batch: out[0] is the value at bar range.beg_idx.
let mut out = vec![0.0; close.len()];
let range = core.sma(0, close.len() - 1, &close, 30, &mut out)?;

// Streaming: open on history, then one call per bar.
let (mut s, last) = core.sma_open(&close, 30)?;
let v = s.update(new_close)?;        // a bar closed
let p = s.peek(forming_close)?;      // bar still forming; state unchanged
```

[API](https://ta-lib.org/api/rust/) · [Streaming](https://ta-lib.org/api/rust/stream/)

</details>

<details>
<summary>Java</summary>

```java
import io.github.talib.Core;
import io.github.talib.OutRange;

Core core = Core.DEFAULT;

// Batch: out[0] is the value at bar r.begIdx().
double[] out = new double[close.length];
OutRange r = core.sma(0, close.length - 1, close, 30, out);

// Streaming: open on history, then one call per bar.
Core.SmaStream s = core.smaOpen(close, 30);
double v = s.update(newClose);       // a bar closed
double p = s.peek(formingClose);     // bar still forming; state unchanged
```

[API](https://ta-lib.org/api/java/) · [Streaming](https://ta-lib.org/api/java/stream/)

</details>

<details>
<summary>C#</summary>

```csharp
using TALib;

var core = Core.Default;

// Batch: outReal[0] is the value at bar r.BegIdx.
var outReal = new double[close.Length];
OutRange r = core.Sma(0, close.Length - 1, close, 30, outReal);

// Streaming: open on history, then one call per bar.
Core.SmaStream s = core.SmaOpen(close, 30);
double v = s.Update(newClose);       // a bar closed
double p = s.Peek(formingClose);     // bar still forming; state unchanged
```

[API](https://ta-lib.org/api/csharp/) · [Streaming](https://ta-lib.org/api/csharp/stream/)

</details>

## Links

- Website and docs: https://ta-lib.org
- Function list: https://ta-lib.org/functions/
- Request a function: [New TA Functions board](https://github.com/orgs/TA-Lib/projects/1)
- Contribute: [CONTRIBUTING.md](CONTRIBUTING.md)
- Report a vulnerability: [SECURITY.md](SECURITY.md)

## License

BSD 3-Clause: free for open-source and commercial use. See [LICENSE](LICENSE).

## Star Count

**Give a** ⭐: backtests show a 100% correlation with maintainer happiness.

[![TA-Lib/ta-lib GitHub star history](website/src/.vuepress/public/assets/images/star-history.svg)](https://github.com/TA-Lib/ta-lib/stargazers)
