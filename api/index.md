---
url: 'https://ta-lib.org/api/index.md'
description: >-
  Calling TA-Lib from C/C++: initialization, the batch calling pattern, sizing
  outputs with the lookback, return codes, the Abstract API and thread safety.
---
# C/C++ Core API

<p><a href="#intro">1.0 Introduction</a></p>

<p><a href="#build">2.0 How to add TA-Lib to your app</a></p>

<p><a href="#ta_func">3.0 Calling into TA-Lib</a></p>

<blockquote>
<p><a href="#init">3.1 Initialize and Shutdown</a><br>
<a href="#direct_call">3.2 Batch Processing</a><br>
<a href="#output_size">3.3 Output Size and Lookback</a><br>
<a href="#display_shift">3.4 Display Shift</a><br>
<a href="#retcode">3.5 Return Codes</a><br></p>
</blockquote>

<p><a href="#advanced">4.0 Advanced Features</a></p>
<blockquote>
<p><a href="#abstract">4.1 Abstract API</a><br>
<a href="#numerical_stability">4.2 Numerical Stability</a><br>
<a href="#candle_settings">4.3 Candlestick Settings</a><br>
<a href="#input_type">4.4 Input Type: float vs. double</a><br>
<a href="#index_range">4.5 Index Range</a><br>
<a href="#multithreading">4.6 High-performance Multi-threading</a></p>
</blockquote>

## 1.0 Introduction {#intro}

<p>The <b>Core API</b> provides:</p>
<ul>
  <li>The lifecycle of the library (<a href="#init">TA_Initialize / TA_Shutdown</a>).</li>
  <li>The global settings (e.g. <a href="/api/unstable-period/">TA_SetUnstablePeriod</a>, <a href="/api/candle-settings/">TA_SetCandleSettings</a>, <a href="/api/ema-variant-settings/">TA_SetEMAVariation</a>).</li>
  <li>Every <a href="#ta_func">TA function</a> in batch form, processing a whole array of data at once.</li>
  <li>Every TA function in <a href="/api/stream/">streaming form</a>, processing a live feed one bar at a time without recomputing the history.</li>
  <li>An optional <a href="#abstract">Abstract API</a> for querying function metadata and calling functions dynamically.</li>
</ul>
<p>You must first <a href="/install/c/">install the C/C++ library</a>, which will provide all the shared/static libraries and headers needed to compile and link your program.</p>

## 2.0 How to add TA-Lib to your app {#build}

<p>In your source code, add <b>#include &quot;ta_libc.h&quot;</b> and link to the library named "ta-lib".</p>

With CMake or pkg-config the paths are found for you; see [Use it from CMake](/install/c/#use-it-from-cmake).

You may need to add TA-Lib to the compiler's and linker's search paths. For example, with gcc:

```sh
-I/usr/local/include/ta-lib -L/usr/local/lib -lta-lib
```

The paths depend on the method used to install. Typical locations for headers (`-I`) are:

* `/usr/local/include/ta-lib`
* `/usr/include/ta-lib`
* `/opt/include/ta-lib`

Typical locations for the libraries (`-L`) are:

* `/usr/lib`
* `/usr/lib64`
* `/usr/local/lib`
* `/usr/local/lib64`
* `/opt/lib`
* `/opt/local/lib`

For [homebrew](https://formulae.brew.sh/formula/ta-lib), use <b>brew --prefix ta-lib</b> to find the paths.

For Windows, look into <b>C:\Program Files\TA-Lib</b> for 64-bit and <b>C:\Program Files (x86)\TA-Lib</b> for 32-bit.

## 3.0 Calling into TA-Lib {#ta_func}

<p>All of TA-Lib's public functions are declared in <a href="https://github.com/TA-Lib/ta-lib/blob/main/include">headers</a>.</p>

### 3.1 Initialize and Shutdown {#init}

<pre>TA_RetCode TA_Initialize( void );
TA_RetCode TA_Shutdown( void );</pre>

<p><b>TA_Initialize</b> must be called once, and only once, per process, before any other API function. After it returns TA_SUCCESS, you can start processing your data in three ways: <a href="#direct_call">batch processing</a>, the <a href="/api/stream/">streaming API</a> or through the <a href="#abstract">Abstract API</a>.</p>
<p><b>TA_Shutdown</b> releases the resources acquired by TA_Initialize. Call it while no other TA function is running and no stream is open, typically just before your application exits; the library must not be used after it.</p>

### 3.2 Batch Processing {#direct_call}

<p>Every function follows the same simple pattern: it reads its inputs from arrays you pass in and writes its results to buffers you allocate.</p>
<p>A function never writes more elements than you request, so the buffers only need to cover the startIdx-to-endIdx range.</p>
<p>As an example, let's walk through TA_MA, a function to calculate a moving average.</p>
<pre>TA_RetCode TA_MA( <span class="ta-arg-range">int          startIdx,</span>
                  <span class="ta-arg-range">int          endIdx,</span>
                  <span class="ta-arg-in">const double inReal[],</span>
                  <span class="ta-arg-opt">int          optInTimePeriod,</span>
                  <span class="ta-arg-opt">int          optInMAType,</span>
                  <span class="ta-arg-out">int         *outBegIdx,</span>
                  <span class="ta-arg-out">int         *outNBElement,</span>
                  <span class="ta-arg-out">double       outReal[]</span>   )
</pre>

<p>All TA functions use the same calling pattern, divided into four groups:</p>
<ul>
<li>
<span class="ta-arg-range">The output will be calculated only for the range specified by startIdx and endIdx. These are zero-based indices into the input arrays.</span></li>
<li>
<span class="ta-arg-in">One or more input arrays are then specified. Typically, these are the "price" data. In this example there is only one input. All input parameter names start with &quot;in&quot;.</span>
</li>
<li><span class="ta-arg-opt">Zero or more optional inputs are then specified. In this example there are two optional inputs. These parameters give finer control specific to each function. If you do not care about a particular optIn, just specify TA_INTEGER_DEFAULT or TA_REAL_DEFAULT (depending on the type). For a moving-average type, use TA_MAType_DEFAULT.</span>
</li>
<li>
<span class="ta-arg-out">One or more output arrays come last. In this example there is only one output (outReal). The parameters outBegIdx and outNBElement always come just before the output arrays.</span>
</li>
</ul>
<p>This calling pattern takes some getting used to, but it lets your app spend time and memory only on the data it actually needs.
</p>
<p>For example, here is how to calculate a 30-day simple moving average (SMA) of daily closing prices:</p>

<pre>double closePrice[400];
double out[400];
int    outBeg;
int    outNBElement;

/* ... initialize your closing price here... */

retCode = TA_MA( <span class="ta-arg-range">0</span>, <span class="ta-arg-range">399</span>,
                 <span class="ta-arg-in">&amp;closePrice[0]</span>,
                 <span class="ta-arg-opt">30</span>, <span class="ta-arg-opt">TA_MAType_SMA</span>,
                 <span class="ta-arg-out">&amp;outBeg</span>, <span class="ta-arg-out">&amp;outNBElement</span>, <span class="ta-arg-out">&amp;out[0]</span> );

/* The output is displayed here */
for( i=0; i &lt; outNBElement; i++ )
   printf( &quot;Day %d = %f\n&quot;, outBeg+i, out[i] );
</pre>

<p>After the call, it is important to check the values returned in outBeg and outNBElement. Even though we requested the whole range (0 to 399), a 30-day average is not defined until the 30th day. Consequently, outBeg will be 29 (zero-based) and
outNBElement will be 400-29 = 371. In other words, only the first 371 elements of out[] are written, and they correspond to input elements 29 through 399.</p>
<p>As another example, if you had requested only the range 125 to 225, outBeg
would be 125 and outNBElement would be 101 (endIdx is inclusive: 225-125+1).
The 30-day minimum is not a problem here, because the 125 closing prices before
the requested range provide the needed history. As you may have guessed, only
the first 101 elements of out[] are written; the rest is left untouched.</p>
<p>Here is another example. This time we calculate a 14-bar exponential moving average
for a single price bar (say, the last of 300 bars):</p>

<pre>double closePrice[300];
double out;
int    outBeg;
int    outNBElement;

/* ... initialize your closing price here... */

retCode = TA_MA( <span class="ta-arg-range">299</span>, <span class="ta-arg-range">299</span>,
                 <span class="ta-arg-in">&amp;closePrice[0]</span>,
                 <span class="ta-arg-opt">14</span>, <span class="ta-arg-opt">TA_MAType_EMA</span>,
                 <span class="ta-arg-out">&amp;outBeg</span>, <span class="ta-arg-out">&amp;outNBElement</span>, <span class="ta-arg-out">&amp;out</span> );</pre>

<p>In this example, outBeg will be 299, outNBElement will be 1, and only one value is written into out.</p>
<p>If you do not provide enough data to calculate even one value, outNBElement will be 0 and outBeg should be ignored.</p>
<p>If the input and output of a TA function are of the same type, the caller can reuse the input buffer to store <b>one of the outputs</b>. The following example works:</p>
<pre>#define BUFFER_SIZE 100
double buffer[BUFFER_SIZE];
...
retCode = TA_MA( <span class="ta-arg-range">0</span>, <span class="ta-arg-range">BUFFER_SIZE-1</span>,
                 <span class="ta-arg-in">&amp;buffer[0]</span>,
                 <span class="ta-arg-opt">30</span>, <span class="ta-arg-opt">TA_MAType_SMA</span>,
                 <span class="ta-arg-out">&amp;outBeg</span>, <span class="ta-arg-out">&amp;outNBElement</span>, <span class="ta-arg-out">&amp;buffer[0]</span> );</pre>
<p>Of course, the input is overwritten, but this avoids allocating a temporary buffer. All TA functions support this.</p>

### 3.3 Output Size and Lookback {#output_size}

<p>
It is important that the output array is large enough. Here are three ways to determine the allocation size; all of them work for every TA function:</p>

| Method           | Description                                                                                                                                                                                                 |
|------------------|-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| Input Matching   | allocationSize = endIdx + 1; <br> **Pros**: Easy to understand and implement. <br> **Cons**: Memory allocation unnecessarily large when requesting a small range.                                              |
| Range Matching   | allocationSize = endIdx - startIdx + 1; <br> **Pros**: Easy to implement. <br> **Cons**: Allocation slightly larger than needed. Example: with startIdx = 0, a 30-period SMA wastes 29 elements because of the lookback. |
| Exact Allocation | lookback = TA_XXXX_Lookback( ... ) ; <br> temp = max( lookback, startIdx ); <br> if( temp > endIdx ) <br>    allocationSize = 0; // No output <br> else <br>    allocationSize = endIdx - temp + 1; <br> **Pros**: Allocates exactly what is needed. <br> **Cons**: Slightly more complex. |

<p>Each TA function has a matching TA_XXXX_Lookback function. Example: for TA_SMA,
it is TA_SMA_Lookback.</p>
<p>The lookback is the number of input elements consumed before the first output is produced. Example: a simple moving average (SMA) of period 10 has a lookback of 9.</p>

### 3.4 Display Shift {#display_shift}

<p>This section is about charting only. Every TA-Lib output is aligned with its input: the value at an index is computed from that bar and earlier ones, never from a later bar, so no output carries hindsight.</p>
<p>A few indicators are conventionally drawn at another bar. The Detrended Price Oscillator, for example, is drawn half a period back, where it appears to use bars that came after it. TA-Lib leaves that move to the chart: each TA function has a matching TA_XXXX_DisplayShift function that tells a charting app where to draw one output:</p>

```c
int shift = TA_DPO_DisplayShift( 20, 0 );   /* period 20, first output: -11 */
```

<p>It takes the optional parameters of TA_XXXX_Lookback, then the index of the output, counted from zero. The result is a number of bars: positive ahead, negative behind, and zero for almost every function. The same answer comes from <b>TA_GetDisplayShift</b> in the <a href="/api/abstract/">Abstract API</a>. The rules are in the <a href="/spec/lookback/#display-shift">specification</a>.</p>

### 3.5 Return Codes {#retcode}

<p>Every TA function returns a <b>TA_RetCode</b>. <b>TA_SUCCESS</b> (zero) means the call completed and wrote its outputs; on anything else, treat outBegIdx and outNBElement as undefined and the output buffers as untouched. <b>TA_ALLOC_ERR</b> is the exception: it is fatal, and nothing about the call is defined past it.</p>
<p>The codes a caller normally encounters:</p>

| Code | Meaning |
|------|---------|
| `TA_SUCCESS` | No error. |
| `TA_LIB_NOT_INITIALIZE` | Not returned to a program that follows the [lifecycle rule](#init). |
| `TA_BAD_PARAM` | A parameter is out of range, or a required pointer is NULL. |
| `TA_ALLOC_ERR` | Allocation failed, most likely out of memory. Fatal: nothing about the call is defined past it. |
| `TA_OUT_OF_RANGE_START_INDEX` | startIdx is negative or above [TA_INDEX_MAX](#index_range). |
| `TA_OUT_OF_RANGE_END_INDEX` | endIdx is negative, above [TA_INDEX_MAX](#index_range), or below startIdx. |

<p>The full list is the TA_RetCode enumeration in <a href="https://github.com/TA-Lib/ta-lib/blob/main/include/ta_defs.h">ta_defs.h</a>. Rather than mapping the codes yourself, <b>TA_SetRetCodeInfo</b> turns any of them - including one this version of the library does not know - into a printable name and description:</p>

```c
TA_RetCodeInfo info;

if( retCode != TA_SUCCESS )
{
   TA_SetRetCodeInfo( retCode, &info );
   printf( "Error %d(%s): %s\n", retCode, info.enumStr, info.infoStr );
}
```

<p>which prints, for example:</p>

```
Error 2(TA_BAD_PARAM): A parameter is out of range
```

<p>The <a href="#output_size">TA_XXXX_Lookback</a> and <a href="#display_shift">TA_XXXX_DisplayShift</a> functions are the exception to the pattern: they return an int rather than a TA_RetCode. A lookback answers <b>-1</b> when a parameter is out of range. Check for that before using the value as an allocation size.</p>

## 4.0 Advanced Features {#advanced}

### 4.1 Abstract API {#abstract}

<p>Instead of hard-coding calls to specific TA functions, an app can look them up by name at run time through the interface in <a href="https://github.com/TA-Lib/ta-lib/blob/main/include/ta_abstract.h">ta_abstract.h</a>, read their inputs, parameters and outputs, and call them. See the <a href="/api/abstract/">Abstract API</a> page.</p>

### 4.2 Numerical Stability {#numerical_stability}

<p><a id="unstable_period"></a>Your value changed when you fed the same bar more history? That is by design: recursive functions converge as history accumulates. See <a href="/api/unstable-period/">Unstable Period</a> for how to mitigate that.</p>
<p>Rounding is a separate axis: floating-point error accumulates over a very long series, which is one reason a call is capped at <a href="#index_range">TA_INDEX_MAX</a>.</p>
<p>Every function documentation page carries a <a href="/functions/stability">numerical-stability property</a>: how much the value at a given bar depends on where the series you passed in begins.</p>

### 4.3 Candlestick Settings {#candle_settings}

<p>The candlestick pattern functions (<b>TA_CDL*</b>) judge each candle against tunable thresholds: is its body "long", its shadow "short", are two candles "near". These thresholds are process-wide settings: change them only while no TA function is running and no stream is open (see <a href="#multithreading">multi-threading</a>).</p>
<p>See the <a href="/api/candle-settings/">Candlestick Settings</a> page for the API, the setting types and their defaults.</p>
<p>What the returned values mean (0 for no pattern, positive for bullish, negative for bearish): <a href="/api/candlestick-outputs/">Candlestick Outputs</a>.</p>

### 4.4 Input Type: float vs. double {#input_type}

<p>Each TA function has two implementations: one accepts input arrays of double, the other of float. The float version carries the &quot;TA_S_&quot; prefix, e.g. TA_S_MA is the float equivalent of TA_MA.</p>
<pre>TA_RetCode TA_MA( int          startIdx,
                  int          endIdx,
                  <b>const double inReal[]</b>,
                  int          optInTimePeriod,
                  TA_MAType    optInMAType,
                  int         *outBegIdx,
                  int         *outNBElement,
                  double       outReal[] );
</pre>
<pre>TA_RetCode TA_S_MA( int          startIdx,
                    int          endIdx,
                    <b>const float  inReal[]</b>,
                    int          optInTimePeriod,
                    TA_MAType    optInMAType,
                    int         *outBegIdx,
                    int         *outNBElement,
                    double       outReal[] );
</pre>

<p>Internally, both versions do all calculations in double &mdash; each float element is converted to double when read. Consequently, both functions produce the same output, bit-for-bit.</p>
<p>Some apps already hold their price data as float. The TA_S_XXXX functions consume such arrays directly (no conversion copy needed) while keeping every intermediate calculation in double.
</p>

### 4.5 Index Range {#index_range}

<p><b>TA_INDEX_MAX</b> is the largest value startIdx or endIdx may take: <b>100,000,000</b>. A call outside the range is rejected rather than computed:</p>

| Condition | Return code |
|-----------|-------------|
| `startIdx < 0` or `startIdx > TA_INDEX_MAX` | `TA_OUT_OF_RANGE_START_INDEX` |
| `endIdx < 0`, `endIdx > TA_INDEX_MAX`, or `endIdx < startIdx` | `TA_OUT_OF_RANGE_END_INDEX` |

<p>For context on the size: 100 million one-minute bars is about 190 years of 24/7 data, or over a millennium of a regular equity session (6.5 hours/day, 252 sessions/year).</p>

<p><code>TA_INDEX_MAX</code> is a sanity bound. Past it, a call is more likely a caller bug than a real need, and it's also untested territory for overflow and rounding error.</p>

### 4.6 High-performance Multi-threading {#multithreading}

<p>TA-Lib is multi-thread safe where it matters most for performance: calling the TA functions themselves (TA_SMA, TA_RSI, ...).</p>

<p>One important caveat: the unstable period, the candle settings and the EMA variation are process-wide. Change them only while no TA function is running and no stream is open; the effect of a change made otherwise is undefined. TA_Shutdown counts as a change. The calls that change them:</p>
<ul>
  <li><a href="#init">TA_Shutdown</a></li>
  <li><a href="/api/unstable-period/">TA_SetUnstablePeriod</a></li>
  <li><a href="/api/candle-settings/">TA_SetCandleSettings, TA_RestoreCandleDefaultSettings</a></li>
  <li><a href="/api/ema-variant-settings/">TA_SetEMAVariation</a></li>
</ul>

<p>Between changes, the application can call the rest of the API from multiple threads (including the ta_abstract.h interface). In the specification: <a href="/spec/settings-threads/#idle-settings">when a C setting may change</a>.</p>

<p>Note: TA-Lib assumes it is linked against a thread-safe malloc/free runtime, which is the default on all modern platforms (Linux, Windows, Mac). In other words, any toolchain supporting C11 or newer is safe.</p>
