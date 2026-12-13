/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

/* Hand-written: ta_codegen never writes this file. */

package talib

import "math"

// The sentinels and bounds of the optional parameters and indices, as C
// defines them.
const (
	RealDefault       = -4e37
	RealMin           = -3e37
	RealMax           = 3e37
	IntegerDefault    = math.MinInt32
	IntegerMin        = math.MinInt32 + 1
	IntegerMax        = math.MaxInt32
	IndexMax          = 100000000
	UnstableAutoPrec4 = IndexMax + 4
	UnstableAutoPrec8 = IndexMax + 8
)

// CandleSetting is one candlestick threshold: Factor times the average of
// RangeType over AvgPeriod previous candles (0: no averaging).
type CandleSetting struct {
	SettingType CandleSettingType
	RangeType   RangeType
	AvgPeriod   int
	Factor      float64
}

// Core holds the settings every call reads: the unstable periods, the
// candlestick settings and the EMA variation. The zero value is ready to use and holds C's defaults,
// as [NewCore] does. A Core is safe to share between goroutines once configured:
// call its setters only while no other goroutine uses it and no stream opened
// on it is in use.
type Core struct {
	unstablePeriod [funcUnstCount]int32
	// Read only while candleCustom is set, so the zero value reads the defaults.
	candleSettings [candleSettingCount]CandleSetting
	candleCustom   bool
	emaVariation   EMAVariation
}

// NewCore returns a Core with C's defaults: no unstable period, the default
// candlestick settings and the default EMA variation.
func NewCore() *Core {
	return &Core{}
}

// candles is the candlestick settings table every call reads.
func (c *Core) candles() *[candleSettingCount]CandleSetting {
	if c.candleCustom {
		return &c.candleSettings
	}
	return &defaultCandleSettings
}

// SetUnstablePeriod sets the extra warm-up bars of one function, or of every
// function given FuncUnstIdALL: 0 to IndexMax, or UnstableAutoPrec4 or
// UnstableAutoPrec8. A rejected call returns BadParam and changes nothing.
func (c *Core) SetUnstablePeriod(id FuncUnstId, period int) error {
	if (period < 0 || period > IndexMax) && period != UnstableAutoPrec4 && period != UnstableAutoPrec8 {
		return BadParam
	}
	if id == FuncUnstIdALL {
		for i := range c.unstablePeriod {
			c.unstablePeriod[i] = int32(period)
		}
		return nil
	}
	if id < 0 || int(id) >= funcUnstCount {
		return BadParam
	}
	c.unstablePeriod[id] = int32(period)
	return nil
}

// UnstablePeriod returns the unstable period set for one function.
func (c *Core) UnstablePeriod(id FuncUnstId) (int, error) {
	if id < 0 || int(id) >= funcUnstCount {
		return 0, BadParam
	}
	return int(c.unstablePeriod[id]), nil
}

// SetEMAVariation selects how the EMA family is seeded; a stream reads
// it when it opens. A value that names no EMAVariation returns BadParam and
// changes nothing.
func (c *Core) SetEMAVariation(variation EMAVariation) error {
	if variation != EMAVariationSmaSeed && variation != EMAVariationFirstBarSeed {
		return BadParam
	}
	c.emaVariation = variation
	return nil
}

// EMAVariation returns how the EMA family is seeded.
func (c *Core) EMAVariation() EMAVariation {
	return c.emaVariation
}

// SetCandleSetting overrides one candlestick setting. avgPeriod is in 0 to
// IndexMax and factor is finite and not negative. A rejected call returns
// BadParam and changes nothing.
func (c *Core) SetCandleSetting(settingType CandleSettingType, rangeType RangeType, avgPeriod int, factor float64) error {
	if settingType < 0 || settingType >= candleSettingCount {
		return BadParam
	}
	if rangeType < RangeTypeRealBody || rangeType > RangeTypeShadows {
		return BadParam
	}
	if avgPeriod < 0 || avgPeriod > IndexMax {
		return BadParam
	}
	if !(factor >= 0 && factor <= math.MaxFloat64) {
		return BadParam
	}
	if !c.candleCustom {
		c.candleSettings = defaultCandleSettings
		c.candleCustom = true
	}
	c.candleSettings[settingType] = CandleSetting{settingType, rangeType, avgPeriod, factor}
	return nil
}

// CandleSetting returns the candlestick setting stored for one attribute.
func (c *Core) CandleSetting(settingType CandleSettingType) (CandleSetting, error) {
	if settingType < 0 || settingType >= candleSettingCount {
		return CandleSetting{}, BadParam
	}
	return c.candles()[settingType], nil
}

// RestoreCandleDefault restores one candlestick setting to its default, or
// every one given CandleSettingTypeAllCandleSettings.
func (c *Core) RestoreCandleDefault(settingType CandleSettingType) error {
	if settingType == CandleSettingTypeAllCandleSettings {
		c.candleCustom = false
		return nil
	}
	if settingType < 0 || settingType >= candleSettingCount {
		return BadParam
	}
	if c.candleCustom {
		c.candleSettings[settingType] = defaultCandleSettings[settingType]
	}
	return nil
}

// The unstable period of one function for one call: the stored count, or
// under an Auto level that level's count.
func (c *Core) unstableCount(id FuncUnstId, prec4, prec8 int32) int32 {
	stored := c.unstablePeriod[id]
	if stored <= IndexMax {
		return stored
	}
	if stored == UnstableAutoPrec4 {
		return prec4
	}
	return prec8
}
