---
title: TA-Lib
description: "Open-source technical analysis library: 200+ indicators (ADX, MACD, RSI), candlestick patterns, batch and streaming. Native C/C++, Java, C#, Rust, TypeScript and Go, plus Python and R wrappers."
toc: false
---

<div align="center" class="home-hero">

<img src="/assets/images/home.png" alt="TA-Lib">

### Technical analysis, battle-tested since 2001

</div>

TA-Lib implements the standard technical analysis algorithms used across the industry, and is often the reference other libraries test their results against.

Official packages of this project: `npm install ta-lib` (TypeScript and JavaScript), `cargo add ta-lib` (Rust), `dotnet add package TA-Lib` (C#), `io.github.ta-lib:ta-lib` on Maven Central (Java), `go get ta-lib.github.io/go` (Go), and `pip install TA-Lib` for the Python wrapper. For C/C++, see [Install](/install/c/).

<div class="home-cards">
<div class="home-card">
<h4>200+ indicators</h4>
<p>ADX, MACD, RSI, Stochastic, Bollinger Bands and more, plus candlestick pattern recognition. <a href="/functions/">See the complete list</a>.</p>
</div>
<div class="home-card">
<h4>Batch and streaming</h4>
<p>Compute a whole array, or update one bar at a time without recomputing the history. <a href="/api/stream/">Streaming API</a>.</p>
</div>
<div class="home-card">
<h4>Native in six languages</h4>
<p><a href="/api/">C/C++</a>, <a href="/api/java/">Java</a>, <a href="/api/csharp/">C#</a>, <a href="/api/rust/">Rust</a>, <a href="/api/typescript/">TypeScript</a> and <a href="/api/go/">Go</a>. Wrappers for Python, R, and <a href="/install/#wrappers">more</a>.</p>
</div>
<div class="home-card">
<h4>Made for integration</h4>
<p>Glue-code friendly. Function metadata drives your UI, parameter range, automation and generated bindings. <a href="/api/abstract/">Abstract API</a>.</p>
</div>
</div>

A 30-bar simple moving average, over an array and then on a live feed:

<!-- @include: ./.vuepress/includes/sma-example.md -->

Open-Source (BSD License). Can be freely integrated in your own open-source or commercial applications.
