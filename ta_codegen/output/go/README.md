# TA-Lib for Go

The official TA-Lib in pure Go: every technical analysis function, batch and streaming. No C library to install.

## Import

```sh
go get ta-lib.github.io/go
```

Import it as `talib "ta-lib.github.io/go"`. It needs Go 1.22 or later.

## Batch

Every function is a method of `Core`, taking the range of bars to compute, the inputs (oldest bar first), the parameters and the output slices:

```go
core := talib.NewCore()
closes := []float64{44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.10, 45.42, 45.84, 46.08}
out := make([]float64, len(closes))
r, err := core.SMA(0, len(closes)-1, closes, 5, out)
if err != nil {
	log.Fatal(err)
}
fmt.Printf("SMA from bar %d: %.3f\n", r.BegIdx, out[:r.NBElement])
```

## Streaming

A stream opens on the history and takes one closed bar at a time, returning the value the batch call computes at that bar:

```go
s, last, err := core.SMAOpen(closes, 5)
if err != nil {
	log.Fatal(err)
}
next, err := s.Update(46.03)
if err != nil {
	log.Fatal(err)
}
fmt.Printf("SMA %.3f, then %.3f\n", last, next)
```

## NaN and ±Inf

Some functions, such as `VWMA` over a window with no volume, can return NaN or ±Inf; their doc comments say so. `encoding/json` returns an error on these values, so replace them, for example with null, before encoding.

## Documentation

https://ta-lib.org/api/go/, and every function's page under https://ta-lib.org/functions/.
