/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

/* Hand-written: ta_codegen never writes this file. Values are ta_regtest's,
 * through the JSON-RPC server; this holds what the server cannot reach. */

package talib

import (
	"errors"
	"go/ast"
	"go/doc"
	"go/parser"
	"go/token"
	"math"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
)

func series(n int) []float64 {
	s := make([]float64, n)
	for i := range s {
		s[i] = 100 + float64(i%17) - float64(i%5)*0.25
	}
	return s
}

func TestPublicTier(t *testing.T) {
	const n = 100
	in := series(n)
	c := NewCore()
	out := make([]float64, n)
	check := func(what string, err, want error) {
		t.Helper()
		if want == nil && err != nil || want != nil && !errors.Is(err, want) {
			t.Errorf("%s: %v, want %v", what, err, want)
		}
	}
	_, err := c.SMA(0, n-1, in, 10, out)
	check("success", err, nil)
	_, err = c.SMA(0, n-1, in, 0, out)
	check("period 0", err, BadParam)
	if strconv.IntSize == 64 {
		big := int64(math.MaxInt32) + 1
		_, err = c.SMA(0, n-1, in, int(big), out)
		check("period beyond int32", err, BadParam)
	}
	_, err = c.SMA(0, n-1, in, 10, out[:10])
	check("short output", err, BadParam)
	_, err = c.SMA(0, n-1, in, 10, nil)
	check("absent output", err, BadParam)
	_, err = c.SMA(0, n-1, in[:n-1], 10, out)
	check("short input", err, BadParam)
	_, err = c.SMA(-1, n-1, in, 10, out)
	check("negative start", err, OutOfRangeStartIndex)
	_, err = c.MA(0, n-1, in, 10, MAType(99), out)
	check("MA type out of range", err, BadParam)
	_, err = c.BBANDS(0, n-1, in, 10, 2, 2, MATypeSMA, out, out, make([]float64, n))
	check("two outputs at one address", err, BadParam)
	buf := append([]float64(nil), in...)
	_, err = c.SMA(0, n-1, buf, 10, buf[1:])
	check("output partly over its input", err, BadParam)
	_, err = c.SMA(0, n-2, buf[1:], 10, buf[:n-1])
	check("output partly before its input", err, BadParam)
	halves := append([]float64(nil), in...)
	_, err = c.SMA(0, 9, halves[:10], 10, halves[50:])
	check("disjoint halves of one array", err, nil)
	want, _ := c.SMA(0, n-1, in, 10, out)
	got, err := c.SMA(0, n-1, buf, 10, buf)
	check("in place", err, nil)
	if got != want {
		t.Errorf("in place: %+v, want %+v", got, want)
	}
	for i := 0; i < want.NBElement; i++ {
		if math.Float64bits(buf[i]) != math.Float64bits(out[i]) {
			t.Fatalf("in place [%d]: %v, want %v", i, buf[i], out[i])
		}
	}
}

func TestLookback(t *testing.T) {
	c := NewCore()
	if lb, err := c.SMALookback(30); lb != 29 || err != nil {
		t.Errorf("SMALookback(30): %d, %v", lb, err)
	}
	if lb, err := c.SMALookback(IntegerDefault); lb != 29 || err != nil {
		t.Errorf("SMALookback(IntegerDefault): %d, %v", lb, err)
	}
	if lb, err := c.SMALookback(0); lb != 0 || !errors.Is(err, BadParam) {
		t.Errorf("SMALookback(0): %d, %v", lb, err)
	}
	if strconv.IntSize == 64 {
		big := int64(math.MaxInt32) + 1
		if lb, err := c.SMALookback(int(big)); lb != 0 || !errors.Is(err, BadParam) {
			t.Errorf("SMALookback(MaxInt32+1): %d, %v", lb, err)
		}
	}
}

func TestDisplayShift(t *testing.T) {
	c := NewCore()
	check := func(what string, got int, err error, want int, wantErr error) {
		t.Helper()
		if got != want || wantErr == nil && err != nil || wantErr != nil && !errors.Is(err, wantErr) {
			t.Errorf("%s: %d, %v; want %d, %v", what, got, err, want, wantErr)
		}
	}
	ds, err := c.DPODisplayShift(20, 0)
	check("DPO(20) output 0", ds, err, -11, nil)
	ds, err = c.DPODisplayShift(IntegerDefault, 0)
	check("DPO at its default", ds, err, -11, nil)
	ds, err = c.ICHIMOKUDisplayShift(9, 30, 52, 2)
	check("ICHIMOKU span A", ds, err, 30, nil)
	ds, err = c.ICHIMOKUDisplayShift(9, 30, 52, 0)
	check("ICHIMOKU conversion line", ds, err, 0, nil)
	ds, err = c.SMADisplayShift(30, 0)
	check("SMA", ds, err, 0, nil)
	ds, err = c.SMADisplayShift(30, 1)
	check("SMA output 1", ds, err, 0, BadParam)
	ds, err = c.SMADisplayShift(30, -1)
	check("SMA output -1", ds, err, 0, BadParam)
	ds, err = c.SMADisplayShift(0, 0)
	check("SMA period 0", ds, err, 0, BadParam)
	ds, err = c.ADDDisplayShift(0)
	check("ADD", ds, err, 0, nil)
}

func TestNoUnsafeOrReflectImport(t *testing.T) {
	files, err := filepath.Glob("*.go")
	if err != nil || len(files) < 100 {
		t.Fatalf("found %d files: %v", len(files), err)
	}
	for _, name := range files {
		if strings.HasSuffix(name, "_test.go") {
			continue
		}
		f, err := parser.ParseFile(token.NewFileSet(), name, nil, parser.ImportsOnly)
		if err != nil {
			t.Fatal(err)
		}
		for _, im := range f.Imports {
			if im.Path.Value == `"unsafe"` || im.Path.Value == `"reflect"` {
				t.Errorf("%s imports %s", name, im.Path.Value)
			}
		}
	}
}

func TestStreamShapes(t *testing.T) {
	c := NewCore()
	in := series(120)
	out := make([]float64, 120)
	r, _ := c.SMA(0, 119, in, 10, out)
	s, last, err := c.SMAOpen(in[:100], 10)
	if err != nil || math.Float64bits(last) != math.Float64bits(out[99-r.BegIdx]) {
		t.Fatalf("SMAOpen: %v, %v", last, err)
	}
	p, err := s.Peek(in[100])
	if err != nil {
		t.Fatal(err)
	}
	v, err := s.Update(in[100])
	if err != nil || math.Float64bits(v) != math.Float64bits(out[100-r.BegIdx]) || math.Float64bits(p) != math.Float64bits(v) {
		t.Errorf("SMA Update %v Peek %v, want %v (%v)", v, p, out[100-r.BegIdx], err)
	}
	for _, bad := range []float64{math.NaN(), math.Inf(1), math.Inf(-1)} {
		before := s.OutRange()
		if _, err := s.Update(bad); !errors.Is(err, BadParam) {
			t.Errorf("Update(%v): %v", bad, err)
		}
		if _, err := s.Peek(bad); !errors.Is(err, BadParam) {
			t.Errorf("Peek(%v): %v", bad, err)
		}
		if s.OutRange() != before {
			t.Errorf("a rejected bar moved the range")
		}
	}

	mc, ms, mh := make([]float64, 120), make([]float64, 120), make([]float64, 120)
	r, _ = c.MACD(0, 119, in, 12, 26, 9, mc, ms, mh)
	h, v0, v1, v2, err := c.MACDOpen(in[:100], 12, 26, 9)
	if err != nil || math.Float64bits(v0) != math.Float64bits(mc[99-r.BegIdx]) || math.Float64bits(v2) != math.Float64bits(mh[99-r.BegIdx]) {
		t.Fatalf("MACDOpen: %v %v %v, %v", v0, v1, v2, err)
	}
	u0, u1, u2, err := h.Update(in[100])
	if err != nil || math.Float64bits(u1) != math.Float64bits(ms[100-r.BegIdx]) {
		t.Errorf("MACD Update: %v %v %v, %v", u0, u1, u2, err)
	}
	if _, _, _, err := h.Peek(math.NaN()); !errors.Is(err, BadParam) {
		t.Errorf("MACD Peek(NaN): %v", err)
	}
}

// A zero Core computes what NewCore's does: three candlestick functions,
// batch and stream, also after a setting was changed and restored.
func TestZeroCoreIsNewCore(t *testing.T) {
	const n, hist = 400, 300
	o, h, l, cl := make([]float64, n), make([]float64, n), make([]float64, n), make([]float64, n)
	for i := range cl {
		mid := 100 + float64(i%23) - float64(i%7)*0.5
		body := float64(i%9-4) * 0.3
		o[i], cl[i] = mid-body, mid+body
		h[i] = math.Max(o[i], cl[i]) + float64(i%5)*0.4
		l[i] = math.Min(o[i], cl[i]) - float64(i%3)*0.6
	}
	type cdl struct {
		name  string
		batch func(c *Core, out []int32) error
		open  func(c *Core) (func(i int) int32, error)
	}
	cdls := []cdl{
		{"CDLHIGHWAVE", func(c *Core, out []int32) error { _, err := c.CDLHIGHWAVE(0, n-1, o, h, l, cl, out); return err },
			func(c *Core) (func(int) int32, error) {
				s, _, err := c.CDLHIGHWAVEOpen(o[:hist], h[:hist], l[:hist], cl[:hist])
				return func(i int) int32 { v, _ := s.Update(o[i], h[i], l[i], cl[i]); return v }, err
			}},
		{"CDLSHORTLINE", func(c *Core, out []int32) error { _, err := c.CDLSHORTLINE(0, n-1, o, h, l, cl, out); return err },
			func(c *Core) (func(int) int32, error) {
				s, _, err := c.CDLSHORTLINEOpen(o[:hist], h[:hist], l[:hist], cl[:hist])
				return func(i int) int32 { v, _ := s.Update(o[i], h[i], l[i], cl[i]); return v }, err
			}},
		{"CDLHAMMER", func(c *Core, out []int32) error { _, err := c.CDLHAMMER(0, n-1, o, h, l, cl, out); return err },
			func(c *Core) (func(int) int32, error) {
				s, _, err := c.CDLHAMMEROpen(o[:hist], h[:hist], l[:hist], cl[:hist])
				return func(i int) int32 { v, _ := s.Update(o[i], h[i], l[i], cl[i]); return v }, err
			}},
	}
	run := func(c *Core, f cdl) []int32 {
		out := make([]int32, n)
		if err := f.batch(c, out); err != nil {
			t.Fatalf("%s: %v", f.name, err)
		}
		next, err := f.open(c)
		if err != nil {
			t.Fatalf("%sOpen: %v", f.name, err)
		}
		for i := hist; i < n; i++ {
			out = append(out, next(i))
		}
		return out
	}
	var zero, restoredAll, restoredOne, custom Core
	for _, c := range []*Core{&restoredAll, &restoredOne, &custom} {
		if err := c.SetCandleSetting(CandleSettingTypeBodyShort, RangeTypeHighLow, 3, 0.5); err != nil {
			t.Fatal(err)
		}
	}
	restoredAll.RestoreCandleDefault(CandleSettingTypeAllCandleSettings)
	restoredOne.RestoreCandleDefault(CandleSettingTypeBodyShort)
	moved := 0
	for _, f := range cdls {
		want := run(NewCore(), f)
		for i, v := range run(&custom, f) {
			if v != want[i] {
				moved++
				break
			}
		}
		hits := 0
		for _, v := range want {
			if v != 0 {
				hits++
			}
		}
		if hits == 0 {
			t.Fatalf("%s finds nothing in the test series", f.name)
		}
		for which, c := range map[string]*Core{"zero": &zero, "restored": &restoredAll, "restored one": &restoredOne} {
			got := run(c, f)
			for i := range want {
				if got[i] != want[i] {
					t.Fatalf("%s, %s Core, value %d: %d, want %d", f.name, which, i, got[i], want[i])
				}
			}
		}
	}
	if moved == 0 {
		t.Fatal("a changed candle setting moves no result: the settings are not read")
	}
	if s, err := zero.CandleSetting(CandleSettingTypeEqual); err != nil || s != defaultCandleSettings[CandleSettingTypeEqual] {
		t.Errorf("a zero Core's Equal setting: %+v, %v", s, err)
	}
}

// A handle that peeked, and one whose clone was fed other bars, must answer
// what an untouched twin answers: a ring (SMA) and sub-handles (STOCH).
func TestPeekAndCloneLeaveTheHandle(t *testing.T) {
	c := NewCore()
	cl := series(160)
	hi, lo := make([]float64, 160), make([]float64, 160)
	for i := range cl {
		hi[i], lo[i] = cl[i]+2, cl[i]-2
	}

	ref, _, _ := c.SMAOpen(cl[:60], 10)
	peeked, _, _ := c.SMAOpen(cl[:60], 10)
	for k := 0; k < 5; k++ {
		_, _ = peeked.Peek(1e6 + float64(k))
	}
	src, _, _ := c.SMAOpen(cl[:60], 10)
	fork := src.Clone()
	for bar := 60; bar < 80; bar++ {
		_, _ = fork.Update(2 * cl[bar])
	}
	for bar := 60; bar < 160; bar++ {
		want, _ := ref.Update(cl[bar])
		for i, h := range []*SMAStream{peeked, src} {
			if got, _ := h.Update(cl[bar]); math.Float64bits(got) != math.Float64bits(want) {
				t.Fatalf("SMA bar %d: handle %d answers %v, want %v", bar, i, got, want)
			}
		}
	}

	open := func() *STOCHStream {
		s, _, _, err := c.STOCHOpen(hi[:60], lo[:60], cl[:60], 5, 3, MATypeEMA, 3, MATypeSMA)
		if err != nil {
			t.Fatal(err)
		}
		return s
	}
	sref, speeked, ssrc := open(), open(), open()
	for k := 0; k < 5; k++ {
		_, _, _ = speeked.Peek(1e6, -1e6, float64(k))
	}
	sfork := ssrc.Clone()
	for bar := 60; bar < 80; bar++ {
		_, _, _ = sfork.Update(hi[bar]+50, lo[bar]-50, cl[bar])
	}
	for bar := 60; bar < 160; bar++ {
		k0, d0, _ := sref.Update(hi[bar], lo[bar], cl[bar])
		for i, h := range []*STOCHStream{speeked, ssrc} {
			k, d, _ := h.Update(hi[bar], lo[bar], cl[bar])
			if math.Float64bits(k) != math.Float64bits(k0) || math.Float64bits(d) != math.Float64bits(d0) {
				t.Fatalf("STOCH bar %d: handle %d answers %v %v, want %v %v", bar, i, k, d, k0, d0)
			}
		}
	}
}

func TestOpenAndFillRejectsAliasing(t *testing.T) {
	c := NewCore()
	in := series(100)
	buf := append([]float64(nil), in...)
	if _, _, err := c.SMAOpenAndFill(buf, 10, buf); !errors.Is(err, BadParam) {
		t.Errorf("output is the input: %v", err)
	}
	if _, _, err := c.SMAOpenAndFill(buf[:91], 10, buf[9:]); !errors.Is(err, BadParam) {
		t.Errorf("output partly over the input: %v", err)
	}
	out := make([]float64, 400)
	if _, _, err := c.MACDOpenAndFill(in, 12, 26, 9, out[:100], out[:100], out[200:300]); !errors.Is(err, BadParam) {
		t.Errorf("two outputs at one address: %v", err)
	}
	if _, _, err := c.MACDOpenAndFill(in, 12, 26, 9, out[:100], out[50:150], out[200:300]); !errors.Is(err, BadParam) {
		t.Errorf("two outputs overlapping: %v", err)
	}
	if _, _, err := c.MACDOpenAndFill(in, 12, 26, 9, out[:100], out[100:200], out[200:300]); err != nil {
		t.Errorf("disjoint outputs: %v", err)
	}
}

// pkg.go.dev and go doc show what this sees: every exported identifier's doc
// comment, starting with its name.
func TestEveryExportedIdentifierIsDocumented(t *testing.T) {
	names, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	fset := token.NewFileSet()
	var files []*ast.File
	for _, name := range names {
		if strings.HasSuffix(name, "_test.go") {
			continue
		}
		f, err := parser.ParseFile(fset, name, nil, parser.ParseComments)
		if err != nil {
			t.Fatal(err)
		}
		files = append(files, f)
	}
	p, err := doc.NewFromFiles(fset, files, "ta-lib.github.io/go")
	if err != nil {
		t.Fatal(err)
	}
	checked := 0
	starts := func(name, text string) {
		checked++
		if !strings.HasPrefix(text, name+" ") {
			first, _, _ := strings.Cut(text, "\n")
			t.Errorf("%s: doc %q does not start with its name", name, first)
		}
	}
	values := func(vs []*doc.Value) {
		for _, v := range vs {
			checked++
			if strings.TrimSpace(v.Doc) == "" {
				t.Errorf("%v: no doc comment", v.Names)
			}
		}
	}
	starts("Package", p.Doc)
	values(p.Consts)
	values(p.Vars)
	for _, f := range p.Funcs {
		starts(f.Name, f.Doc)
	}
	for _, typ := range p.Types {
		starts(typ.Name, typ.Doc)
		values(typ.Consts)
		values(typ.Vars)
		for _, f := range typ.Funcs {
			starts(f.Name, f.Doc)
		}
		for _, m := range typ.Methods {
			if !strings.HasPrefix(m.Doc, m.Name+" ") {
				t.Errorf("%s.%s: doc does not start with its name", typ.Name, m.Name)
			}
			checked++
		}
	}
	if checked < 1000 {
		t.Fatalf("checked only %d identifiers", checked)
	}
	t.Logf("%d exported identifiers and groups documented", checked)
}

// TestEMAVariation holds C's TA_SetEMAVariation on one Core: a refused value
// changes nothing, two Cores answer by their own setting, and a stream keeps
// the one it opened under after the Core moves on.
func TestEMAVariation(t *testing.T) {
	if got := NewCore().EMAVariation(); got != EMAVariationSmaSeed {
		t.Fatalf("a new Core answers %v, want SMA_SEED", got)
	}
	first := NewCore()
	if err := first.SetEMAVariation(EMAVariationFirstBarSeed); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []EMAVariation{2, -1, 99} {
		if err := first.SetEMAVariation(bad); !errors.Is(err, BadParam) {
			t.Errorf("SetEMAVariation(%d) = %v, want BadParam", bad, err)
		}
		if got := first.EMAVariation(); got != EMAVariationFirstBarSeed {
			t.Fatalf("a refused SetEMAVariation(%d) left %v", bad, got)
		}
	}

	in := make([]float64, 120)
	for i := range in {
		in[i] = 100 + 10*math.Sin(float64(i)/7) + 3*math.Cos(float64(i)/3)
	}
	dflt := make([]float64, len(in))
	fb := make([]float64, len(in))
	rd, err := NewCore().EMA(0, len(in)-1, in, 10, dflt)
	if err != nil {
		t.Fatal(err)
	}
	rf, err := first.EMA(0, len(in)-1, in, 10, fb)
	if err != nil {
		t.Fatal(err)
	}
	if rd != rf {
		t.Fatalf("the EMA variation moved the range: %v vs %v", rd, rf)
	}
	if dflt[0] == fb[0] {
		t.Fatal("two Cores answered the same first EMA value")
	}
	k, e := 2.0/11.0, in[0]
	for i := 1; i <= rf.BegIdx; i++ {
		e = k*in[i] + (1-k)*e
	}
	if math.Abs(fb[0]-e) > 1e-12*math.Abs(e) {
		t.Errorf("FIRST_BAR_SEED is not seeded on bar 0: %v vs %v", fb[0], e)
	}

	st, _, err := first.EMAOpen(in[:60], 10)
	if err != nil {
		t.Fatal(err)
	}
	if err := first.SetEMAVariation(EMAVariationSmaSeed); err != nil {
		t.Fatal(err)
	}
	for i := 60; i < len(in); i++ {
		v, err := st.Update(in[i])
		if err != nil {
			t.Fatal(err)
		}
		if math.Float64bits(v) != math.Float64bits(fb[i-rf.BegIdx]) {
			t.Fatalf("bar %d: the open stream answered %v, the FIRST_BAR_SEED batch %v", i, v, fb[i-rf.BegIdx])
		}
	}
}

// Every refusal runs on a fresh Core too: a setter that marked its table
// custom before validating would pass on a Core already custom.
func TestSettingsRefuseAndReadBack(t *testing.T) {
	tunedDoji := CandleSetting{CandleSettingTypeBodyDoji, RangeTypeRealBody, 7, 0.25}
	edge := CandleSetting{CandleSettingTypeNear, RangeTypeShadows, IndexMax, 0}
	tuned := NewCore()
	for i, err := range []error{
		tuned.SetUnstablePeriod(FuncUnstIdALL, UnstableAutoPrec8),
		tuned.SetUnstablePeriod(FuncUnstIdEMA, UnstableAutoPrec4),
		tuned.SetUnstablePeriod(FuncUnstIdRSI, IndexMax),
		tuned.SetCandleSetting(tunedDoji.SettingType, tunedDoji.RangeType, tunedDoji.AvgPeriod, tunedDoji.Factor),
		tuned.SetCandleSetting(edge.SettingType, edge.RangeType, edge.AvgPeriod, edge.Factor),
	} {
		if err != nil {
			t.Fatalf("setter %d: %v", i, err)
		}
	}
	for id := FuncUnstId(0); id < funcUnstCount; id++ {
		want := UnstableAutoPrec8
		switch id {
		case FuncUnstIdEMA:
			want = UnstableAutoPrec4
		case FuncUnstIdRSI:
			want = IndexMax
		}
		if got, err := tuned.UnstablePeriod(id); got != want || err != nil {
			t.Errorf("UnstablePeriod(%d): %d, %v; want %d", id, got, err, want)
		}
	}
	for st := CandleSettingType(0); st < candleSettingCount; st++ {
		want := defaultCandleSettings[st]
		switch st {
		case tunedDoji.SettingType:
			want = tunedDoji
		case edge.SettingType:
			want = edge
		}
		if got, err := tuned.CandleSetting(st); got != want || err != nil {
			t.Errorf("CandleSetting(%d): %+v, %v; want %+v", st, got, err, want)
		}
	}

	set := func(st CandleSettingType, rt RangeType, avgPeriod int, factor float64) func(*Core) error {
		return func(c *Core) error { return c.SetCandleSetting(st, rt, avgPeriod, factor) }
	}
	doji, hl := CandleSettingTypeBodyDoji, RangeTypeHighLow
	refusals := []struct {
		what string
		call func(c *Core) error
	}{
		{"unstable id -1", func(c *Core) error { return c.SetUnstablePeriod(-1, 5) }},
		{"unstable id past the last", func(c *Core) error { return c.SetUnstablePeriod(funcUnstCount, 5) }},
		{"unstable id below the wildcard", func(c *Core) error { return c.SetUnstablePeriod(FuncUnstIdALL-1, 5) }},
		{"candle type -1", set(-1, hl, 5, 1)},
		{"candle wildcard", set(CandleSettingTypeAllCandleSettings, hl, 5, 1)},
		{"restore type -1", func(c *Core) error { return c.RestoreCandleDefault(-1) }},
		{"restore past the wildcard", func(c *Core) error { return c.RestoreCandleDefault(CandleSettingTypeAllCandleSettings + 1) }},
		{"range type -1", set(doji, -1, 5, 1)},
		{"range type past Shadows", set(doji, RangeTypeShadows+1, 5, 1)},
		{"avgPeriod -1", set(doji, hl, -1, 1)},
		{"avgPeriod IndexMax+1", set(doji, hl, IndexMax+1, 1)},
		{"factor -0.5", set(doji, hl, 5, -0.5)},
		{"factor NaN", set(doji, hl, 5, math.NaN())},
		{"factor +Inf", set(doji, hl, 5, math.Inf(1))},
		{"factor -Inf", set(doji, hl, 5, math.Inf(-1))},
		{"read the unstable wildcard", func(c *Core) error { _, err := c.UnstablePeriod(FuncUnstIdALL); return err }},
		{"read unstable id past the last", func(c *Core) error { _, err := c.UnstablePeriod(funcUnstCount); return err }},
		{"read the candle wildcard", func(c *Core) error { _, err := c.CandleSetting(CandleSettingTypeAllCandleSettings); return err }},
		{"read candle type -1", func(c *Core) error { _, err := c.CandleSetting(-1); return err }},
	}
	for _, c := range []*Core{NewCore(), tuned} {
		before := *c
		for _, r := range refusals {
			if err := r.call(c); err != BadParam {
				t.Errorf("%s: %v, want BadParam", r.what, err)
			}
			if *c != before {
				t.Fatalf("a refused %s changed the Core", r.what)
			}
		}
	}
}

func TestOpenArgumentContract(t *testing.T) {
	const n = 60
	c := NewCore()
	in := series(n)
	hi, lo := make([]float64, n), make([]float64, n)
	for i := range in {
		hi[i], lo[i] = in[i]+2, in[i]-2
	}
	checked := 0
	check := func(what string, err, want error) {
		t.Helper()
		checked++
		if err != want {
			t.Errorf("%s: %v, want %v", what, err, want)
		}
	}
	const paint = -7.5
	painted := func(k int) []float64 {
		s := make([]float64, k)
		for i := range s {
			s[i] = paint
		}
		return s
	}
	untouched := func(what string, bufs ...[]float64) {
		t.Helper()
		for _, b := range bufs {
			for i, v := range b {
				if v != paint {
					t.Fatalf("%s wrote [%d] = %v", what, i, v)
				}
			}
		}
	}

	// A range ending inside the lookback writes nothing, so only presence can refuse it.
	one := make([]float64, 1)
	_, err := c.SMA(0, 5, in, 10, nil)
	check("rB4 nil output", err, BadParam)
	_, err = c.SMA(0, 5, in, 10, []float64{})
	check("rB4 empty output", err, BadParam)
	_, err = c.SMA(0, 5, in, 10, one)
	check("rB4 control", err, nil)
	_, err = c.MACD(0, 5, in, 12, 26, 9, one, nil, make([]float64, 1))
	check("rB4 MACD second output nil", err, BadParam)

	// Beside an empty history, presence must answer ahead of rS7.
	_, _, err = c.SMAOpenAndFill(nil, 10, nil)
	check("rS4 nil output, empty history", err, BadParam)
	_, _, err = c.SMAOpenAndFill(nil, 10, one)
	check("rS4 control", err, InsufficientHistory)
	_, _, err = c.MACDOpenAndFill(nil, 12, 26, 9, one, make([]float64, 1), []float64{})
	check("rS4 MACD third output empty, empty history", err, BadParam)
	_, _, err = c.ADXOpen(hi, nil, in, 14)
	check("rS4 ADXOpen nil later input", err, BadParam)
	_, _, err = c.ADXOpenAndFill(hi, lo, nil, 14, make([]float64, n))
	check("rS4 ADXOpenAndFill nil later input", err, BadParam)

	lookback := func(lb int, err error) int {
		if err != nil {
			t.Fatal(err)
		}
		return lb
	}
	periods := make([]float64, n)
	for i := range periods {
		periods[i] = float64(2 + i%15)
	}
	macdLb := lookback(c.MACDLookback(12, 26, 9))
	fills := []struct {
		name string
		lb   int
		fill func(out []float64) ([][]float64, error)
	}{
		{"SMA", lookback(c.SMALookback(10)), func(o []float64) ([][]float64, error) {
			_, _, err := c.SMAOpenAndFill(in, 10, o)
			return nil, err
		}},
		{"MA identity arm", lookback(c.MALookback(1, MATypeSMA)), func(o []float64) ([][]float64, error) {
			_, _, err := c.MAOpenAndFill(in, 1, MATypeSMA, o)
			return nil, err
		}},
		{"MA", lookback(c.MALookback(10, MATypeEMA)), func(o []float64) ([][]float64, error) {
			_, _, err := c.MAOpenAndFill(in, 10, MATypeEMA, o)
			return nil, err
		}},
		{"MAVP", lookback(c.MAVPLookback(2, 16, MATypeSMA)), func(o []float64) ([][]float64, error) {
			_, _, err := c.MAVPOpenAndFill(in, periods, 2, 16, MATypeSMA, o)
			return nil, err
		}},
		{"MACD signal", macdLb, func(o []float64) ([][]float64, error) {
			m0, m2 := painted(n-macdLb), painted(n-macdLb)
			_, _, err := c.MACDOpenAndFill(in, 12, 26, 9, m0, o, m2)
			return [][]float64{m0, m2}, err
		}},
	}
	for _, f := range fills {
		short := painted(n - f.lb - 1)
		others, err := f.fill(short)
		check("rS5 "+f.name+" output one short", err, BadParam)
		untouched("rS5 "+f.name, append(others, short)...)
		exact := painted(n - f.lb)
		_, err = f.fill(exact)
		check("rS5 "+f.name+" exact output", err, nil)
		if exact[0] == paint || exact[len(exact)-1] == paint {
			t.Errorf("rS5 %s: the exact output was not filled", f.name)
		}
	}
	adxOut := painted(n)
	for _, bad := range [][]float64{lo[:n-1], append(append([]float64(nil), lo...), lo[0])} {
		_, _, err = c.ADXOpen(hi, bad, in, 14)
		check("rS5 ADXOpen later input of another length", err, BadParam)
		_, _, err = c.ADXOpenAndFill(hi, lo, bad, 14, adxOut)
		check("rS5 ADXOpenAndFill later input of another length", err, BadParam)
	}
	untouched("rS5 ADX", adxOut)

	if strconv.IntSize == 64 {
		// Only the length may be read: a read faults in 800 MB.
		huge := make([]float64, IndexMax+2)
		_, _, err = c.SMAOpen(huge, 10)
		check("rS2 SMAOpen", err, OutOfRangeEndIndex)
		_, _, err = c.SMAOpenAndFill(huge, 10, nil)
		check("rS2 SMAOpenAndFill ahead of its absent output", err, OutOfRangeEndIndex)
		_, _, _, _, err = c.MACDOpen(huge, 12, 26, 9)
		check("rS2 MACDOpen", err, OutOfRangeEndIndex)
		_, _, err = c.ADXOpenAndFill(huge, huge, huge, 14, nil)
		check("rS2 ADXOpenAndFill", err, OutOfRangeEndIndex)
	}
	if checked < 20 {
		t.Fatalf("checked only %d calls", checked)
	}
}

// The counters are placed directly: reaching the ceiling by Advance takes
// IndexMax calls.
func TestIndexCeiling(t *testing.T) {
	c := NewCore()
	in := series(60)
	s, _, err := c.SMAOpen(in, 10)
	if err != nil {
		t.Fatal(err)
	}
	m, _, _, _, err := c.MACDOpen(in, 12, 26, 9)
	if err != nil {
		t.Fatal(err)
	}
	s.outRangeCount = IndexMax - s.outRangeBegIdx
	m.outRangeCount = IndexMax - m.outRangeBegIdx
	if _, err := s.Update(101); err != nil {
		t.Fatalf("SMA bar IndexMax by Update: %v", err)
	}
	if err := m.Advance(); err != nil {
		t.Fatalf("MACD bar IndexMax by Advance: %v", err)
	}
	for _, h := range []*SMAStream{s, s.Clone()} {
		r, v := h.OutRange(), h.Value()
		if r.BegIdx+r.NBElement != IndexMax+1 {
			t.Fatalf("SMA range %+v does not end at bar IndexMax", r)
		}
		if _, err := h.Update(102); err != OutOfRangeEndIndex {
			t.Errorf("SMA Update past the ceiling: %v", err)
		}
		if err := h.Advance(); err != OutOfRangeEndIndex {
			t.Errorf("SMA Advance past the ceiling: %v", err)
		}
		if h.OutRange() != r || math.Float64bits(h.Value()) != math.Float64bits(v) {
			t.Errorf("a refused bar moved the SMA handle: %+v %v", h.OutRange(), h.Value())
		}
		if _, err := h.Peek(102); err != nil {
			t.Errorf("SMA Peek at the ceiling: %v", err)
		}
	}
	for _, h := range []*MACDStream{m, m.Clone()} {
		r := h.OutRange()
		if _, _, _, err := h.Update(102); err != OutOfRangeEndIndex {
			t.Errorf("MACD Update past the ceiling: %v", err)
		}
		if err := h.Advance(); err != OutOfRangeEndIndex {
			t.Errorf("MACD Advance past the ceiling: %v", err)
		}
		if h.OutRange() != r {
			t.Errorf("a refused bar moved the MACD range: %+v", h.OutRange())
		}
		if _, _, _, err := h.Peek(102); err != nil {
			t.Errorf("MACD Peek at the ceiling: %v", err)
		}
	}
	// These two count down to the ceiling.
	e, _, err := c.EMAOpen(in, 10)
	if err != nil {
		t.Fatal(err)
	}
	k, _, err := c.KAMAOpen(in, 10)
	if err != nil {
		t.Fatal(err)
	}
	// At a period of 1 the sign of left is set as well.
	e1, _, err := c.EMAOpen(in, 1)
	if err != nil {
		t.Fatal(err)
	}
	k1, _, err := c.KAMAOpen(in, 1)
	if err != nil {
		t.Fatal(err)
	}
	e.left, k.left = 1, 1
	e1.left, k1.left = math.MinInt32+1, math.MinInt32+1
	for name, h := range map[string]interface {
		Advance() error
		Update(float64) (float64, error)
	}{"EMA": e.Clone(), "KAMA": k.Clone(), "EMA advanced": e, "KAMA advanced": k,
		"EMA(1)": e1.Clone(), "KAMA(1)": k1.Clone(), "EMA(1) advanced": e1, "KAMA(1) advanced": k1} {
		if strings.HasSuffix(name, "advanced") {
			err = h.Advance()
		} else {
			_, err = h.Update(101)
		}
		if err != nil {
			t.Fatalf("%s bar IndexMax: %v", name, err)
		}
		if _, err := h.Update(102); err != OutOfRangeEndIndex {
			t.Errorf("%s Update past the ceiling: %v", name, err)
		}
		if err := h.Advance(); err != OutOfRangeEndIndex {
			t.Errorf("%s Advance past the ceiling: %v", name, err)
		}
	}
}

// One of these that outgrows the inliner's budget costs its caller's loop more
// than twice as much, with no other sign.
func TestShortStepsInline(t *testing.T) {
	if runtime.GOARCH != "amd64" && runtime.GOARCH != "arm64" {
		t.Skip("math.FMA is a call here, and its cost is over the budget")
	}
	out, err := exec.Command("go", "build", "-gcflags=-m", ".").CombinedOutput()
	if err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
	for _, f := range []string{
		"EMAStream).Update", "DEMAStream).Update", "SSFStream).Update",
		"SMAStream).Peek", "EMAStream).Peek", "DEMAStream).Peek", "SSFStream).Peek",
	} {
		if !strings.Contains(string(out), "can inline (*"+f+"\n") {
			t.Errorf("%s is not inlined", f)
		}
	}
}

// These handles keep their last two values: Value and Advance must agree with
// Update on which one is the last.
func TestValueAndAdvanceAgreeWithUpdate(t *testing.T) {
	type handle interface {
		Update(float64) (float64, error)
		Advance() error
		Value() float64
		OutRange() OutRange
	}
	c, in := NewCore(), series(64)
	open := map[string]func(n, period int) (handle, error){
		"EMA":   func(n, period int) (handle, error) { h, _, err := c.EMAOpen(in[:n], period); return h, err },
		"ZLEMA": func(n, period int) (handle, error) { h, _, err := c.ZLEMAOpen(in[:n], period); return h, err },
		"EFI": func(n, period int) (handle, error) {
			h, _, err := c.EFIOpen(in[:n], in[:n], period)
			return efiBar{h}, err
		},
	}
	for name, open := range open {
		for _, period := range []int{1, 2, 5} {
			for n := 40; n < 42; n++ {
				h, err := open(n, period)
				if err != nil {
					t.Fatal(err)
				}
				plain, _ := open(n, period)
				for i, x := range in[n:] {
					if i%3 == 1 {
						before, count := h.Value(), h.OutRange().NBElement
						if err := h.Advance(); err != nil || h.Value() != before || h.OutRange().NBElement != count+1 {
							t.Fatalf("%s(%d) from %d, bar %d: Advance moved the value or not the range", name, period, n, i)
						}
					}
					got, _ := h.Update(x)
					want, _ := plain.Update(x)
					if got != want || h.Value() != want {
						t.Fatalf("%s(%d) from %d, bar %d: %v, Value %v, want %v", name, period, n, i, got, h.Value(), want)
					}
				}
			}
		}
	}
}

type efiBar struct{ *EFIStream }

func (h efiBar) Update(x float64) (float64, error) { return h.EFIStream.Update(x, x) }

// No opener selects arm 99: only a corrupted handle reaches the guard.
func TestInternalErrorIsReturned(t *testing.T) {
	s, _, err := NewCore().MAOpen(series(60), 10, MATypeSMA)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.Peek(100); err != nil {
		t.Fatalf("control: %v", err)
	}
	s.arm = 99
	if _, err := s.Peek(100); err != InternalError || err.Error() != "TA_INTERNAL_ERROR" {
		t.Errorf("Peek on an arm no opener selects: %v", err)
	}
}
