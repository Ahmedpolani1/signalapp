// AURUM SMC Premium Trading Signal Dashboard - Core Calculations & UI Sync Engine
let chart, candleSeries, overlayCanvas, overlayCtx;
let currentInterval = '5m';
let symbol = 'XAUUSDT';
let candlesData = [];
let htfCandlesData = [];
let smcLevels = null;
let smcLevelsHTF = null;
let wsConnection = null;
let fundamentalBias = 'AUTO';

// ISP WebSockets Block Fallback variables
let wsErrorCount = 0;
let pollingInterval = null;
let isPollingFallbackActive = false;

// Lucide API version compatibility stub
const originalCreateIcons = typeof lucide !== 'undefined' ? lucide.createIcons : null;
const originalCreateImages = typeof lucide !== 'undefined' ? lucide.createImages : null;

function refreshIcons() {
  if (typeof lucide !== 'undefined') {
    if (originalCreateIcons) originalCreateIcons();
    else if (originalCreateImages) originalCreateImages();
  }
}
if (typeof lucide !== 'undefined') {
  lucide.createImages = refreshIcons;
  lucide.createIcons = refreshIcons;
}

// Settings
const pivotPeriod = 3; // Swing high/low lookback
let showOB = true;
let showFVG = true;
let showStructure = true;
let showSweeps = true;
let showPD = true;
let showSR = true;
let activeTradeSetup = null;

// Helper to determine if symbol is futures
function isFuturesSymbol(sym) {
  return sym === 'XAUUSDT';
}

// Symbol names mapping
const symbolNames = {
  'XAUUSDT': 'XAU/USD (Gold Futures)',
  'PAXGUSDT': 'XAU/USD (Gold Spot)',
  'BTCUSDT': 'BTC/USDT (Bitcoin)',
  'ETHUSDT': 'ETH/USDT (Ethereum)',
  'SOLUSDT': 'SOL/USDT (Solana)',
  'EURUSDT': 'EUR/USDT (Euro/Dollar)',
  'GBPUSDT': 'GBP/USDT (Pound/Dollar)'
};

// Map interval to Higher Timeframe (HTF)
function getHigherTimeframe(interval) {
  switch (interval) {
    case '5m': return '1h';
    case '15m': return '1h';
    case '1h': return '4h';
    case '4h': return '1d';
    case '1d': return '1w';
    default: return '1h';
  }
}

// Sound Generator using Web Audio API
function playSignalSound(type) {
  try {
    const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    
    if (type === 'bullish') {
      // Ascending chime
      osc.type = 'sine';
      osc.frequency.setValueAtTime(523.25, audioCtx.currentTime); // C5
      osc.frequency.exponentialRampToValueAtTime(880, audioCtx.currentTime + 0.15); // A5
      gain.gain.setValueAtTime(0.08, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.35);
      osc.start();
      osc.stop(audioCtx.currentTime + 0.35);
    } else if (type === 'bearish') {
      // Descending chime
      osc.type = 'sine';
      osc.frequency.setValueAtTime(587.33, audioCtx.currentTime); // D5
      osc.frequency.exponentialRampToValueAtTime(293.66, audioCtx.currentTime + 0.15); // D4
      gain.gain.setValueAtTime(0.08, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.35);
      osc.start();
      osc.stop(audioCtx.currentTime + 0.35);
    }
  } catch (e) {
    console.warn("Audio Context blocked or not supported", e);
  }
}

// Log message helper
function addLogEntry(msg, type = 'system') {
  const container = document.getElementById('event-log-container');
  if (!container) return;
  
  const now = new Date();
  const timeStr = now.toTimeString().split(' ')[0];
  
  const entry = document.createElement('div');
  entry.className = `log-entry ${type}`;
  entry.innerHTML = `
    <span class="log-time">${timeStr}</span>
    <span class="log-msg">${msg}</span>
  `;
  
  container.appendChild(entry);
  container.scrollTop = container.scrollHeight;
  
  // Keep logs to max 100 entries
  while (container.children.length > 100) {
    container.removeChild(container.firstChild);
  }
}

// Calculate Average Body Size for Displacement checks
function getAverageBodySize(candles, index, lookback = 10) {
  let sum = 0;
  let count = 0;
  for (let i = Math.max(0, index - lookback); i < index; i++) {
    if (candles[i]) {
      sum += Math.abs(candles[i].close - candles[i].open);
      count++;
    }
  }
  return count > 0 ? sum / count : 0;
}

// Calculate Average Volume for Volume validation
function getAverageVolume(candles, index, lookback = 10) {
  let sum = 0;
  let count = 0;
  for (let i = Math.max(0, index - lookback); i < index; i++) {
    if (candles[i] && candles[i].volume) {
      sum += candles[i].volume;
      count++;
    }
  }
  return count > 0 ? sum / count : 0;
}

// Calculate Average True Range (ATR) for volatility stop loss
function calculateATR(candles, period = 14) {
  if (candles.length < period + 1) return new Array(candles.length).fill(0);
  const atr = new Array(candles.length).fill(0);
  const tr = [];
  
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    const prevC = candles[i - 1];
    const trVal = Math.max(
      c.high - c.low,
      Math.abs(c.high - prevC.close),
      Math.abs(c.low - prevC.close)
    );
    tr.push(trVal);
  }
  
  let trSum = 0;
  for (let i = 0; i < period; i++) {
    trSum += tr[i];
  }
  let currentAtr = trSum / period;
  atr[period] = currentAtr;
  
  for (let i = period + 1; i < candles.length; i++) {
    const trVal = tr[i - 1];
    currentAtr = (currentAtr * (period - 1) + trVal) / period;
    atr[i] = currentAtr;
  }
  
  // Fill initial values
  for (let i = 0; i < period; i++) {
    atr[i] = atr[period];
  }
  return atr;
}

// Helper to determine active high-volume session (London/NY overlap)
function isHighVolumeSession(timestamp) {
  const date = new Date(timestamp * 1000);
  const utcHour = date.getUTCHours();
  // London starts 07:00 UTC, NY ends 21:00 UTC
  return utcHour >= 7 && utcHour < 21;
}

// Core SMC Calculations Engine (LuxAlgo inspired)
function calculateSMC(candles) {
  if (candles.length < 25) return null;
  
  const len = candles.length;
  const swingHighs = [];
  const swingLows = [];
  const activeOBs = [];
  const activeFVGs = [];
  const breakEvents = [];
  const liquiditySweeps = [];
  
  let currentTrend = 'neutral';
  
  // 1. Pivot Highs and Lows Detection
  for (let i = pivotPeriod; i < len - pivotPeriod; i++) {
    let isHigh = true;
    let isLow = true;
    
    for (let j = 1; j <= pivotPeriod; j++) {
      if (candles[i].high < candles[i - j].high || candles[i].high < candles[i + j].high) {
        isHigh = false;
      }
      if (candles[i].low > candles[i - j].low || candles[i].low > candles[i + j].low) {
        isLow = false;
      }
    }
    
    if (isHigh) {
      swingHighs.push({ index: i, price: candles[i].high, time: candles[i].time, broken: false, swept: false });
    }
    if (isLow) {
      swingLows.push({ index: i, price: candles[i].low, time: candles[i].time, broken: false, swept: false });
    }
  }

  // 2. Identify BOS / CHoCH, Liquidity Sweeps, and Order Blocks
  let lastSH = null;
  let lastSL = null;
  
  for (let i = 10; i < len; i++) {
    const candle = candles[i];
    const avgBody = getAverageBodySize(candles, i, 10);
    const bodySize = Math.abs(candle.close - candle.open);
    const displacement = bodySize >= avgBody * 1.3;
    
    const avgVol = getAverageVolume(candles, i, 10);
    const highVolume = avgVol > 0 ? (candle.volume >= avgVol * 1.3) : true;
    
    // Find unmitigated swing points
    const shBefore = swingHighs.filter(h => h.index < i && !h.broken && !h.swept);
    const slBefore = swingLows.filter(l => l.index < i && !l.broken && !l.swept);
    
    lastSH = shBefore.length > 0 ? shBefore[shBefore.length - 1] : null;
    lastSL = slBefore.length > 0 ? slBefore[slBefore.length - 1] : null;
    
    // Check for Liquidity Sweeps
    if (lastSL && candle.low < lastSL.price && candle.close > lastSL.price) {
      lastSL.swept = true;
      liquiditySweeps.push({
        type: 'bullish',
        price: lastSL.price,
        time: candle.time,
        index: i,
        sweptIndex: lastSL.index
      });
    }
    
    if (lastSH && candle.high > lastSH.price && candle.close < lastSH.price) {
      lastSH.swept = true;
      liquiditySweeps.push({
        type: 'bearish',
        price: lastSH.price,
        time: candle.time,
        index: i,
        sweptIndex: lastSH.index
      });
    }

    // Bullish Structure Break (BOS / CHoCH)
    if (lastSH && candle.close > lastSH.price) {
      lastSH.broken = true;
      // Break is more valid if it has displacement
      let type = 'BOS';
      if (currentTrend === 'bearish') {
        type = 'CHoCH';
      }
      currentTrend = 'bullish';
      
      breakEvents.push({
        type: type,
        direction: 'bullish',
        price: lastSH.price,
        time: candle.time,
        index: i,
        displacement: displacement,
        highVolume: highVolume
      });
      
      // Find origin of the breakout impulse (lowest point between swing point and breakout)
      let lowestIndex = lastSH.index;
      for (let k = lastSH.index; k < i; k++) {
        if (candles[k].low < candles[lowestIndex].low) {
          lowestIndex = k;
        }
      }
      
      // Define Bullish OB: Last down candle around lowest point
      let obIndex = lowestIndex;
      for (let k = lowestIndex; k >= Math.max(0, lowestIndex - 5); k--) {
        if (candles[k].close < candles[k].open) {
          obIndex = k;
          break;
        }
      }
      
      activeOBs.push({
        type: 'bullish',
        top: candles[obIndex].high,
        bottom: candles[obIndex].low,
        startTime: candles[obIndex].time,
        startIndex: obIndex,
        breakIndex: i,
        active: true,
        strong: displacement && highVolume
      });
    }
    
    // Bearish Structure Break (BOS / CHoCH)
    if (lastSL && candle.close < lastSL.price) {
      lastSL.broken = true;
      let type = 'BOS';
      if (currentTrend === 'bullish') {
        type = 'CHoCH';
      }
      currentTrend = 'bearish';
      
      breakEvents.push({
        type: type,
        direction: 'bearish',
        price: lastSL.price,
        time: candle.time,
        index: i,
        displacement: displacement,
        highVolume: highVolume
      });
      
      // Find origin of the breakout impulse (highest point between swing point and breakout)
      let highestIndex = lastSL.index;
      for (let k = lastSL.index; k < i; k++) {
        if (candles[k].high > candles[highestIndex].high) {
          highestIndex = k;
        }
      }
      
      // Define Bearish OB: Last up candle around highest point
      let obIndex = highestIndex;
      for (let k = highestIndex; k >= Math.max(0, highestIndex - 5); k--) {
        if (candles[k].close > candles[k].open) {
          obIndex = k;
          break;
        }
      }
      
      activeOBs.push({
        type: 'bearish',
        top: candles[obIndex].high,
        bottom: candles[obIndex].low,
        startTime: candles[obIndex].time,
        startIndex: obIndex,
        breakIndex: i,
        active: true,
        strong: displacement && highVolume
      });
    }
    
    // Evaluate OB Mitigation (Price pierces the block)
    activeOBs.forEach(ob => {
      if (ob.active && i > ob.breakIndex) {
        if (ob.type === 'bullish' && candle.low < ob.bottom) {
          ob.active = false;
          ob.mitigationTime = candle.time;
        } else if (ob.type === 'bearish' && candle.high > ob.top) {
          ob.active = false;
          ob.mitigationTime = candle.time;
        }
      }
    });
  }
  
  // 3. Fair Value Gaps (FVG) Detection
  for (let i = 2; i < len; i++) {
    const c1 = candles[i - 2];
    const c2 = candles[i - 1];
    const c3 = candles[i];
    
    // Bullish FVG (Candle 3 Low > Candle 1 High)
    if (c3.low > c1.high) {
      activeFVGs.push({
        type: 'bullish',
        top: c3.low,
        bottom: c1.high,
        startTime: c2.time,
        startIndex: i - 1,
        active: true
      });
    }
    // Bearish FVG (Candle 3 High < Candle 1 Low)
    else if (c3.high < c1.low) {
      activeFVGs.push({
        type: 'bearish',
        top: c1.low,
        bottom: c3.high,
        startTime: c2.time,
        startIndex: i - 1,
        active: true
      });
    }
    
    // Evaluate FVG Mitigation (Price fills the gap)
    activeFVGs.forEach(fvg => {
      if (fvg.active && i > fvg.startIndex + 1) {
        if (fvg.type === 'bullish' && c3.low < fvg.bottom) {
          fvg.active = false;
          fvg.mitigationTime = c3.time;
        } else if (fvg.type === 'bearish' && c3.high > fvg.top) {
          fvg.active = false;
          fvg.mitigationTime = c3.time;
        }
      }
    });
  }

  // Calculate EMA 50
  const ema50 = calculateEMA(candles, 50);
  
  // --- Premium vs. Discount Zones ---
  let maxPrice = -Infinity;
  let minPrice = Infinity;
  const rangeLimit = Math.min(candles.length, 120);
  for (let idx = candles.length - rangeLimit; idx < candles.length; idx++) {
    if (candles[idx].high > maxPrice) maxPrice = candles[idx].high;
    if (candles[idx].low < minPrice) minPrice = candles[idx].low;
  }
  const equilibrium = (maxPrice + minPrice) / 2;
  const pdRange = { maxPrice, minPrice, equilibrium };

  // --- S&R Clusters from swing highs and lows ---
  const srClusters = [];
  const allPivots = [...swingHighs, ...swingLows];
  const tolerance = 0.002; // 0.2% price range tolerance for clustering
  
  allPivots.forEach(pivot => {
    let foundCluster = false;
    for (let cluster of srClusters) {
      if (Math.abs(cluster.price - pivot.price) / pivot.price <= tolerance) {
        cluster.count++;
        cluster.price = (cluster.price * (cluster.count - 1) + pivot.price) / cluster.count;
        foundCluster = true;
        break;
      }
    }
    if (!foundCluster) {
      srClusters.push({ price: pivot.price, count: 1 });
    }
  });

  let keySR = srClusters
    .filter(lvl => lvl.count >= 2)
    .sort((a, b) => b.count - a.count)
    .slice(0, 5)
    .map(lvl => lvl.price);

  if (keySR.length < 3) {
    const recentHighs = swingHighs.slice(-3).map(h => h.price);
    const recentLows = swingLows.slice(-3).map(l => l.price);
    recentHighs.forEach(p => { if (!keySR.includes(p)) keySR.push(p); });
    recentLows.forEach(p => { if (!keySR.includes(p)) keySR.push(p); });
  }
  const srLevelsList = keySR.slice(0, 6).sort((a, b) => a - b);

  const atrValues = calculateATR(candles, 14);
  const latestAtr = atrValues.length > 0 ? atrValues[atrValues.length - 1] : 0;
  
  return {
    swingHighs,
    swingLows,
    activeOBs,
    activeFVGs,
    breakEvents,
    liquiditySweeps,
    trend: currentTrend,
    ema50: ema50,
    pdRange,
    srLevelsList,
    atr: latestAtr
  };
}

// EMA helper function
function calculateEMA(candles, period) {
  if (candles.length < period) {
    return new Array(candles.length).fill(null);
  }
  const ema = [];
  const k = 2 / (period + 1);
  let sma = 0;
  
  for (let i = 0; i < period; i++) {
    if (candles[i]) {
      sma += candles[i].close;
    }
  }
  sma = sma / period;
  ema[period - 1] = sma;
  
  for (let i = period; i < candles.length; i++) {
    const prevEma = ema[i - 1];
    ema[i] = candles[i].close * k + (prevEma !== undefined && prevEma !== null ? prevEma : sma) * (1 - k);
  }
  return ema;
}

// Consolidated Signal Analysis with Multi-Timeframe and Liquidity Confluences
function evaluateSignal(latestCandle, smc) {
  if (!smc) return { verdict: 'NEUTRAL', score: 0, reason: 'Syncing...' };
  
  const currentPrice = latestCandle.close;
  let bullishScore = 0;
  let bearishScore = 0;
  let reasons = [];
  
  // 0. Session Timing Filter (London & NY session overlap)
  const highVolSession = isHighVolumeSession(latestCandle.time);
  if (!highVolSession) {
    bullishScore -= 15;
    bearishScore -= 15;
    reasons.push("Session Warning: Low-Volume Hours (Filter active)");
  }
  
  // 1. Check active Order Blocks (with Volume validation)
  const activeBullOBs = smc.activeOBs.filter(ob => ob.active && ob.type === 'bullish');
  const activeBearOBs = smc.activeOBs.filter(ob => ob.active && ob.type === 'bearish');
  
  const inBullOB = activeBullOBs.some(ob => currentPrice >= ob.bottom && currentPrice <= ob.top);
  const inStrongBullOB = activeBullOBs.some(ob => ob.strong && currentPrice >= ob.bottom && currentPrice <= ob.top);
  
  const inBearOB = activeBearOBs.some(ob => currentPrice >= ob.bottom && currentPrice <= ob.top);
  const inStrongBearOB = activeBearOBs.some(ob => ob.strong && currentPrice >= ob.bottom && currentPrice <= ob.top);
  
  if (inBullOB) {
    bullishScore += 25;
    reasons.push("Price inside Bullish Order Block (Demand)");
  }
  if (inStrongBullOB) {
    bullishScore += 15;
    reasons.push("Strong Institutional Volume confirmed in OB");
  }
  
  if (inBearOB) {
    bearishScore += 25;
    reasons.push("Price inside Bearish Order Block (Supply)");
  }
  if (inStrongBearOB) {
    bearishScore += 15;
    reasons.push("Strong Institutional Volume confirmed in OB");
  }
  
  // 2. Check active FVGs
  const activeBullFVGs = smc.activeFVGs.filter(fvg => fvg.active && fvg.type === 'bullish');
  const activeBearFVGs = smc.activeFVGs.filter(fvg => fvg.active && fvg.type === 'bearish');
  
  const inBullFVG = activeBullFVGs.some(fvg => currentPrice >= fvg.bottom && currentPrice <= fvg.top);
  const inBearFVG = activeBearFVGs.some(fvg => currentPrice >= fvg.bottom && currentPrice <= fvg.top);
  
  if (inBullFVG) {
    bullishScore += 10;
    reasons.push("Price filling Bullish FVG Imbalance");
  }
  if (inBearFVG) {
    bearishScore += 10;
    reasons.push("Price filling Bearish FVG Imbalance");
  }
  
  // 3. Local Market Structure Trend
  if (smc.trend === 'bullish') {
    bullishScore += 15;
    reasons.push("Local trend is Bullish");
  } else if (smc.trend === 'bearish') {
    bearishScore += 15;
    reasons.push("Local trend is Bearish");
  }
  
  // 4. Higher Timeframe (HTF) Trend Confluence
  if (smcLevelsHTF) {
    if (smcLevelsHTF.trend === 'bullish') {
      bullishScore += 20;
      reasons.push("HTF trend is Bullish (MTF Confluence)");
    } else if (smcLevelsHTF.trend === 'bearish') {
      bearishScore += 20;
      reasons.push("HTF trend is Bearish (MTF Confluence)");
    }
    
    // Check if price is in active HTF Order Block
    const activeHTFBullOBs = smcLevelsHTF.activeOBs.filter(ob => ob.active && ob.type === 'bullish');
    const activeHTFBearOBs = smcLevelsHTF.activeOBs.filter(ob => ob.active && ob.type === 'bearish');
    const inHTFBullOB = activeHTFBullOBs.some(ob => currentPrice >= ob.bottom && currentPrice <= ob.top);
    const inHTFBearOB = activeHTFBearOBs.some(ob => currentPrice >= ob.bottom && currentPrice <= ob.top);
    
    if (inHTFBullOB) {
      bullishScore += 15;
      reasons.push("Price in HTF Bullish OB (Major Demand)");
    }
    if (inHTFBearOB) {
      bearishScore += 15;
      reasons.push("Price in HTF Bearish OB (Major Supply)");
    }
  }

  // 5. Liquidity Sweep Confluence (Recent sweep in last 3 candles)
  const recentSweeps = smc.liquiditySweeps.filter(s => {
    const candleIndex = candlesData.findIndex(c => c.time === s.time);
    return candleIndex >= candlesData.length - 3;
  });
  
  const hasRecentBullSweep = recentSweeps.some(s => s.type === 'bullish');
  const hasRecentBearSweep = recentSweeps.some(s => s.type === 'bearish');
  
  if (hasRecentBullSweep) {
    bullishScore += 25;
    reasons.push("Bullish Liquidity Sweep (Stop Hunt Hunted)");
  }
  if (hasRecentBearSweep) {
    bearishScore += 25;
    reasons.push("Bearish Liquidity Sweep (Stop Hunt Hunted)");
  }

  // 6. EMA 50 trend alignment
  const lastEmaIndex = smc.ema50.length - 1;
  if (lastEmaIndex >= 0 && smc.ema50[lastEmaIndex]) {
    const currentEma = smc.ema50[lastEmaIndex];
    if (currentPrice > currentEma) {
      bullishScore += 10;
    } else {
      bearishScore += 10;
    }
  }

  // 7. Premium / Discount Zone Filter (Strict execution rules)
  const isDiscount = currentPrice < smc.pdRange.equilibrium;
  const isPremium = currentPrice > smc.pdRange.equilibrium;
  
  if (isDiscount) {
    bullishScore += 10;
  } else if (isPremium) {
    bearishScore += 10;
  }

  let verdict = 'NEUTRAL';
  let score = 0;
  let finalReason = "Waiting for zone entries and confluences.";
  
  if (bullishScore > bearishScore) {
    score = Math.min(100, Math.round((bullishScore / 130) * 100));
    if (score >= 60 && isDiscount) {
      verdict = 'STRONG BUY';
    } else if (score >= 35) {
      // If we have a buy score but we are in premium, downgrade to Neutral or weak Buy
      verdict = isDiscount ? 'BUY' : 'NEUTRAL';
      if (!isDiscount && score >= 35) {
        finalReason = "Buy setup rejected: Price is in Premium Zone (High Risk)";
      }
    }
    if (verdict.includes('BUY')) {
      finalReason = reasons.filter(r => r.includes("Bullish") || r.includes("Demand") || r.includes("Sweep") || r.includes("HTF")).join(" | ");
    }
  } else if (bearishScore > bullishScore) {
    score = Math.min(100, Math.round((bearishScore / 130) * 100));
    if (score >= 60 && isPremium) {
      verdict = 'STRONG SELL';
    } else if (score >= 35) {
      verdict = isPremium ? 'SELL' : 'NEUTRAL';
      if (!isPremium && score >= 35) {
        finalReason = "Sell setup rejected: Price is in Discount Zone (Low Risk)";
      }
    }
    if (verdict.includes('SELL')) {
      finalReason = reasons.filter(r => r.includes("Bearish") || r.includes("Supply") || r.includes("Sweep") || r.includes("HTF")).join(" | ");
    }
  }
  
  // Resolve Auto Bias using HTF Trend (Macro Filter)
  let activeBias = fundamentalBias;
  if (fundamentalBias === 'AUTO') {
    if (smcLevelsHTF && smcLevelsHTF.trend) {
      activeBias = smcLevelsHTF.trend.toUpperCase(); // 'BULLISH' or 'BEARISH'
    } else {
      activeBias = 'NEUTRAL';
    }
  }
  
  // Fundamental / Trend Bias Filter
  if (verdict.includes('BUY') && activeBias === 'BEARISH') {
    verdict = 'NEUTRAL';
    finalReason = "Buy setup rejected: Macro HTF Trend is BEARISH (Auto Filter)";
  } else if (verdict.includes('SELL') && activeBias === 'BULLISH') {
    verdict = 'NEUTRAL';
    finalReason = "Sell setup rejected: Macro HTF Trend is BULLISH (Auto Filter)";
  }
  
  if (score === 0) score = 10; // Baseline
  if (verdict === 'NEUTRAL' && !finalReason.includes("rejected")) {
    finalReason = "Waiting for price to sweep liquidity or hit Order Blocks.";
  }
  
  let entry = null;
  let sl = null;
  let tp1 = null;
  let tp2 = null;
  let tp3 = null;
  let rr = 0;

  if (verdict.includes('BUY')) {
    entry = currentPrice;
    
    // Volatility-adjusted stop loss buffer using ATR (half of 14-period ATR) or fallback 0.05%
    const atrBuffer = smc.atr ? smc.atr * 0.5 : currentPrice * 0.0005;
    const obBottoms = activeBullOBs.map(ob => ob.bottom);
    const swingLowsPrices = smc.swingLows.slice(-3).map(l => l.price);
    const sweepLows = smc.liquiditySweeps.slice(-2).map(s => s.price);
    const minRef = Math.min(...obBottoms, ...swingLowsPrices, ...sweepLows, currentPrice * 0.998);
    sl = minRef - atrBuffer; 
    
    const risk = entry - sl;
    tp1 = entry + risk * 1.0;
    
    // TP2 targets supply zones or 1.5R (Scalper Core)
    const bearOBBottoms = activeBearOBs.map(ob => ob.bottom).filter(p => p > entry);
    tp2 = bearOBBottoms.length > 0 ? Math.min(...bearOBBottoms) : entry + risk * 1.5;
    
    // TP3 targets recent high or 2.5R
    const swingHighPrices = smc.swingHighs.slice(-3).map(h => h.price).filter(p => p > entry);
    tp3 = swingHighPrices.length > 0 ? Math.max(...swingHighPrices) : entry + risk * 2.5;
    
    // Safety thresholds
    if (tp2 <= tp1) tp2 = entry + risk * 1.5;
    if (tp3 <= tp2) tp3 = entry + risk * 2.5;
    
    rr = (tp2 - entry) / risk;
  } else if (verdict.includes('SELL')) {
    entry = currentPrice;
    
    // Volatility-adjusted stop loss buffer using ATR (half of 14-period ATR) or fallback 0.05%
    const atrBuffer = smc.atr ? smc.atr * 0.5 : currentPrice * 0.0005;
    const obTops = activeBearOBs.map(ob => ob.top);
    const swingHighsPrices = smc.swingHighs.slice(-3).map(h => h.price);
    const sweepHighs = smc.liquiditySweeps.slice(-2).map(s => s.price);
    const maxRef = Math.max(...obTops, ...swingHighsPrices, ...sweepHighs, currentPrice * 1.002);
    sl = maxRef + atrBuffer; 
    
    const risk = sl - entry;
    tp1 = entry - risk * 1.0;
    
    // TP2 targets demand zones or 1.5R (Scalper Core)
    const bullOBTops = activeBullOBs.map(ob => ob.top).filter(p => p < entry);
    tp2 = bullOBTops.length > 0 ? Math.max(...bullOBTops) : entry - risk * 1.5;
    
    // TP3 targets swing low or 2.5R
    const swingLowPrices = smc.swingLows.slice(-3).map(l => l.price).filter(p => p < entry);
    tp3 = swingLowPrices.length > 0 ? Math.min(...swingLowPrices) : entry - risk * 2.5;
    
    // Safety thresholds
    if (tp2 >= tp1) tp2 = entry - risk * 1.5;
    if (tp3 >= tp2) tp3 = entry - risk * 2.5;
    
    rr = (entry - tp2) / risk;
  }

  return { verdict, score, reason: finalReason, entry, sl, tp1, tp2, tp3, rr };
}

// Chart overlay canvas drawing
function setupOverlayCanvas() {
  const chartDiv = document.getElementById('tv-chart');
  if (!chartDiv) return;
  
  const oldCanvas = document.getElementById('chart-overlay');
  if (oldCanvas) oldCanvas.remove();
  
  overlayCanvas = document.createElement('canvas');
  overlayCanvas.id = 'chart-overlay';
  overlayCanvas.style.position = 'absolute';
  overlayCanvas.style.top = '0';
  overlayCanvas.style.left = '0';
  overlayCanvas.style.width = '100%';
  overlayCanvas.style.height = '100%';
  overlayCanvas.style.pointerEvents = 'none';
  overlayCanvas.style.zIndex = '2';
  
  chartDiv.appendChild(overlayCanvas);
  overlayCtx = overlayCanvas.getContext('2d');
  
  resizeOverlay();
}

function resizeOverlay() {
  if (!overlayCanvas) return;
  const chartDiv = document.getElementById('tv-chart');
  overlayCanvas.width = chartDiv.clientWidth;
  overlayCanvas.height = chartDiv.clientHeight;
}

function drawSMCOverlays() {
  if (!overlayCtx || !chart || !candleSeries || !smcLevels || !candlesData.length) return;
  
  overlayCtx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
  
  const timeScale = chart.timeScale();
  const visibleRange = timeScale.getVisibleRange();
  if (!visibleRange) return;
  
  // 1. Draw Order Blocks
  if (showOB) {
    smcLevels.activeOBs.forEach(ob => {
      const xStart = timeScale.timeToCoordinate(ob.startTime);
      if (xStart === null) return;
      
      const yTop = candleSeries.priceToCoordinate(ob.top);
      const yBottom = candleSeries.priceToCoordinate(ob.bottom);
      if (yTop === null || yBottom === null) return;
      
      let xEnd = overlayCanvas.width;
      if (!ob.active && ob.mitigationTime) {
        const xMit = timeScale.timeToCoordinate(ob.mitigationTime);
        if (xMit !== null) xEnd = xMit;
      }
      
      if (xStart > xEnd) return;
      
      overlayCtx.save();
      if (ob.type === 'bullish') {
        overlayCtx.fillStyle = ob.strong ? 'rgba(0, 229, 255, 0.12)' : 'rgba(0, 229, 255, 0.06)';
        overlayCtx.strokeStyle = ob.strong ? 'rgba(0, 229, 255, 0.65)' : 'rgba(0, 229, 255, 0.3)';
      } else {
        overlayCtx.fillStyle = ob.strong ? 'rgba(255, 0, 127, 0.12)' : 'rgba(255, 0, 127, 0.06)';
        overlayCtx.strokeStyle = ob.strong ? 'rgba(255, 0, 127, 0.65)' : 'rgba(255, 0, 127, 0.3)';
      }
      
      overlayCtx.lineWidth = ob.strong ? 2 : 1;
      overlayCtx.beginPath();
      overlayCtx.rect(xStart, yTop, xEnd - xStart, yBottom - yTop);
      overlayCtx.fill();
      overlayCtx.stroke();
      
      // Label
      overlayCtx.fillStyle = ob.type === 'bullish' ? '#00e5ff' : '#ff007f';
      overlayCtx.font = ob.strong ? 'bold 10px JetBrains Mono' : '9px JetBrains Mono';
      overlayCtx.fillText(`${ob.type === 'bullish' ? '+OB' : '-OB'}${ob.strong ? ' (Disp)' : ''}`, xStart + 8, yTop + 14);
      overlayCtx.restore();
    });
  }
  
  // 2. Draw Fair Value Gaps (FVG)
  if (showFVG) {
    smcLevels.activeFVGs.forEach(fvg => {
      const xStart = timeScale.timeToCoordinate(fvg.startTime);
      if (xStart === null) return;
      
      const yTop = candleSeries.priceToCoordinate(fvg.top);
      const yBottom = candleSeries.priceToCoordinate(fvg.bottom);
      if (yTop === null || yBottom === null) return;
      
      let xEnd = overlayCanvas.width;
      if (!fvg.active && fvg.mitigationTime) {
        const xMit = timeScale.timeToCoordinate(fvg.mitigationTime);
        if (xMit !== null) xEnd = xMit;
      }
      
      if (xStart > xEnd) return;
      
      overlayCtx.save();
      overlayCtx.fillStyle = 'rgba(255, 215, 0, 0.035)';
      overlayCtx.strokeStyle = 'rgba(255, 215, 0, 0.22)';
      overlayCtx.lineWidth = 1;
      overlayCtx.setLineDash([3, 3]);
      
      overlayCtx.beginPath();
      overlayCtx.rect(xStart, yTop, xEnd - xStart, yBottom - yTop);
      overlayCtx.fill();
      overlayCtx.stroke();
      
      // Label
      overlayCtx.fillStyle = 'rgba(255, 215, 0, 0.7)';
      overlayCtx.font = '9px JetBrains Mono';
      overlayCtx.fillText(`FVG (${fvg.type === 'bullish' ? '+' : '-'})`, xStart + 8, yTop + 12);
      overlayCtx.restore();
    });
  }

  // 3. Draw Liquidity Sweeps
  if (showSweeps && smcLevels.liquiditySweeps) {
    smcLevels.liquiditySweeps.forEach(sweep => {
      const sweptCandle = candlesData[sweep.sweptIndex];
      if (!sweptCandle) return;
      
      const xStart = timeScale.timeToCoordinate(sweptCandle.time);
      const xEnd = timeScale.timeToCoordinate(sweep.time);
      if (xStart === null || xEnd === null) return;
      
      const yVal = candleSeries.priceToCoordinate(sweep.price);
      if (yVal === null) return;
      
      overlayCtx.save();
      overlayCtx.strokeStyle = 'rgba(255, 215, 0, 0.65)'; // Gold for sweeps
      overlayCtx.lineWidth = 1.5;
      overlayCtx.setLineDash([4, 3]);
      
      overlayCtx.beginPath();
      overlayCtx.moveTo(xStart, yVal);
      overlayCtx.lineTo(xEnd, yVal);
      overlayCtx.stroke();
      
      // Draw small marker indicator dot at sweep origin
      overlayCtx.fillStyle = '#ffd700';
      overlayCtx.beginPath();
      overlayCtx.arc(xEnd, yVal, 4, 0, 2 * Math.PI);
      overlayCtx.fill();
      
      // Label
      overlayCtx.font = 'bold 9px JetBrains Mono';
      overlayCtx.fillText(`LQ SWEEP ($${sweep.price.toFixed(2)})`, xStart + 8, yVal - 4);
      overlayCtx.restore();
    });
  }

  // 4. Draw Premium vs. Discount Zones
  if (showPD && smcLevels.pdRange) {
    const { maxPrice, minPrice, equilibrium } = smcLevels.pdRange;
    const yMax = candleSeries.priceToCoordinate(maxPrice);
    const yMin = candleSeries.priceToCoordinate(minPrice);
    const yEq = candleSeries.priceToCoordinate(equilibrium);
    
    if (yMax !== null && yMin !== null && yEq !== null) {
      overlayCtx.save();
      
      // Premium (Upper Half) - translucent red
      overlayCtx.fillStyle = 'rgba(255, 0, 127, 0.012)';
      overlayCtx.fillRect(0, yMax, overlayCanvas.width, yEq - yMax);
      
      // Discount (Lower Half) - translucent cyan
      overlayCtx.fillStyle = 'rgba(0, 229, 255, 0.012)';
      overlayCtx.fillRect(0, yEq, overlayCanvas.width, yMin - yEq);
      
      // Equilibrium Line - dashed gold
      overlayCtx.strokeStyle = 'rgba(255, 215, 0, 0.35)';
      overlayCtx.lineWidth = 1;
      overlayCtx.setLineDash([5, 5]);
      overlayCtx.beginPath();
      overlayCtx.moveTo(0, yEq);
      overlayCtx.lineTo(overlayCanvas.width, yEq);
      overlayCtx.stroke();
      
      // Labels
      overlayCtx.font = 'bold 9px JetBrains Mono';
      
      overlayCtx.fillStyle = 'rgba(255, 0, 127, 0.5)';
      overlayCtx.fillText("PREMIUM (SELL ZONE)", 15, yMax + 14);
      
      overlayCtx.fillStyle = 'rgba(255, 215, 0, 0.6)';
      overlayCtx.fillText("EQUILIBRIUM (50%)", overlayCanvas.width - 130, yEq - 4);
      
      overlayCtx.fillStyle = 'rgba(0, 229, 255, 0.5)';
      overlayCtx.fillText("DISCOUNT (BUY ZONE)", 15, yMin - 8);
      
      overlayCtx.restore();
    }
  }

  // 5. Draw Support & Resistance Levels
  if (showSR && smcLevels.srLevelsList) {
    overlayCtx.save();
    overlayCtx.lineWidth = 1;
    overlayCtx.setLineDash([4, 4]);
    
    smcLevels.srLevelsList.forEach(levelPrice => {
      const yCoord = candleSeries.priceToCoordinate(levelPrice);
      if (yCoord === null) return;
      
      const isSupport = levelPrice < candlesData[candlesData.length - 1].close;
      
      if (isSupport) {
        overlayCtx.strokeStyle = 'rgba(0, 229, 255, 0.22)'; // Cyan for support
        overlayCtx.fillStyle = 'rgba(0, 229, 255, 0.4)';
      } else {
        overlayCtx.strokeStyle = 'rgba(255, 0, 127, 0.22)'; // Magenta for resistance
        overlayCtx.fillStyle = 'rgba(255, 0, 127, 0.4)';
      }
      
      overlayCtx.beginPath();
      overlayCtx.moveTo(0, yCoord);
      overlayCtx.lineTo(overlayCanvas.width, yCoord);
      overlayCtx.stroke();
      
      // Draw small label
      overlayCtx.font = '9px JetBrains Mono';
      const labelText = `${isSupport ? 'SUP' : 'RES'} ($${levelPrice.toFixed(2)})`;
      overlayCtx.fillText(labelText, overlayCanvas.width - 120, yCoord + 12);
    });
    
    overlayCtx.restore();
  }

  // 6. Draw Active Trade Setup Lines
  if (activeTradeSetup && activeTradeSetup.entry) {
    const { entry, sl, tp1, tp2, tp3 } = activeTradeSetup;
    
    const yEntry = candleSeries.priceToCoordinate(entry);
    const ySl = candleSeries.priceToCoordinate(sl);
    const yTp1 = candleSeries.priceToCoordinate(tp1);
    const yTp2 = candleSeries.priceToCoordinate(tp2);
    const yTp3 = candleSeries.priceToCoordinate(tp3);
    
    overlayCtx.save();
    
    // Entry Line - Dashed White
    if (yEntry !== null) {
      overlayCtx.strokeStyle = 'rgba(255, 255, 255, 0.7)';
      overlayCtx.lineWidth = 1;
      overlayCtx.setLineDash([2, 2]);
      overlayCtx.beginPath();
      overlayCtx.moveTo(0, yEntry);
      overlayCtx.lineTo(overlayCanvas.width, yEntry);
      overlayCtx.stroke();
      overlayCtx.fillStyle = 'rgba(255, 255, 255, 0.8)';
      overlayCtx.font = 'bold 9px JetBrains Mono';
      overlayCtx.fillText(`ENTRY: $${entry.toFixed(2)}`, 10, yEntry - 4);
    }
    
    // Stop Loss Line - Dashed Red
    if (ySl !== null) {
      overlayCtx.strokeStyle = 'rgba(255, 0, 127, 0.85)';
      overlayCtx.lineWidth = 1.5;
      overlayCtx.setLineDash([4, 4]);
      overlayCtx.beginPath();
      overlayCtx.moveTo(0, ySl);
      overlayCtx.lineTo(overlayCanvas.width, ySl);
      overlayCtx.stroke();
      overlayCtx.fillStyle = 'rgba(255, 0, 127, 0.9)';
      overlayCtx.font = 'bold 9px JetBrains Mono';
      overlayCtx.fillText(`STOP LOSS: $${sl.toFixed(2)}`, 10, ySl - 4);
    }
    
    // Take Profits - Dashed Green
    const tps = [
      { price: tp1, label: 'TP1', y: yTp1 },
      { price: tp2, label: 'TP2 (Core)', y: yTp2 },
      { price: tp3, label: 'TP3', y: yTp3 }
    ];
    
    tps.forEach(tp => {
      if (tp.y !== null) {
        overlayCtx.strokeStyle = 'rgba(0, 229, 255, 0.8)';
        overlayCtx.lineWidth = 1.2;
        overlayCtx.setLineDash([3, 3]);
        overlayCtx.beginPath();
        overlayCtx.moveTo(0, tp.y);
        overlayCtx.lineTo(overlayCanvas.width, tp.y);
        overlayCtx.stroke();
        overlayCtx.fillStyle = 'rgba(0, 229, 255, 0.9)';
        overlayCtx.font = 'bold 9px JetBrains Mono';
        overlayCtx.fillText(`${tp.label}: $${tp.price.toFixed(2)}`, 10, tp.y - 4);
      }
    });
    
    overlayCtx.restore();
  }
}

// Set up TradingView Chart
function initChart() {
  const chartContainer = document.getElementById('tv-chart');
  if (!chartContainer) return;
  
  chartContainer.innerHTML = `
    <div id="chart-loader" class="chart-loader">
      <div class="spinner"></div>
      <p>Fetching market data and calculating SMC levels...</p>
    </div>
  `;
  
  const width = chartContainer.clientWidth;
  const height = chartContainer.clientHeight;
  
  chart = LightweightCharts.createChart(chartContainer, {
    width: width,
    height: height,
    layout: {
      background: { color: '#07090e' },
      textColor: '#94a3b8',
    },
    grid: {
      vertLines: { color: '#141a27' },
      horzLines: { color: '#141a27' },
    },
    crosshair: {
      mode: LightweightCharts.CrosshairMode.Normal,
    },
    rightPriceScale: {
      borderColor: '#1a2336',
    },
    timeScale: {
      borderColor: '#1a2336',
      timeVisible: true,
      secondsVisible: false,
    },
  });
  
  candleSeries = chart.addCandlestickSeries({
    upColor: '#00c853',
    downColor: '#d50000',
    borderDownColor: '#d50000',
    borderUpColor: '#00c853',
    wickDownColor: '#d50000',
    wickUpColor: '#00c853',
  });
  
  setupOverlayCanvas();
  
  chart.timeScale().subscribeVisibleLogicalRangeChange(() => {
    drawSMCOverlays();
  });
  
  window.addEventListener('resize', () => {
    if (chart) {
      chart.resize(chartContainer.clientWidth, chartContainer.clientHeight);
      resizeOverlay();
      drawSMCOverlays();
    }
  });
}

// Fetch historical data (Standard + HTF)
async function fetchHistory(interval) {
  wsErrorCount = 0;
  stopPolling();
  try {
    if (typeof LightweightCharts === 'undefined') {
      throw new Error("TradingView Charts fail to load. Please check your internet connection.");
    }
    
    initChart();
    addLogEntry(`Syncing historical candles for ${symbolNames[symbol] || symbol} (${interval})...`, 'system');
    
    const apiBase = isFuturesSymbol(symbol) ? 'https://fapi.binance.com/fapi/v1' : 'https://api.binance.com/api/v3';
    const limit = 400;
    const url = `${apiBase}/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`;
    
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8000);
    
    let res;
    try {
      res = await fetch(url, { signal: controller.signal });
    } catch (fetchErr) {
      if (fetchErr.name === 'AbortError') {
        throw new Error("Standard timeframe API request timed out. Binance might be blocked.");
      }
      throw fetchErr;
    } finally {
      clearTimeout(timeoutId);
    }
    
    const data = await res.json();
    if (!Array.isArray(data)) throw new Error("Invalid API response format");
    
    candlesData = data.map(item => ({
      time: item[0] / 1000,
      open: parseFloat(item[1]),
      high: parseFloat(item[2]),
      low: parseFloat(item[3]),
      close: parseFloat(item[4]),
      volume: parseFloat(item[5])
    }));
    
    // Now Fetch HTF history
    const htfInterval = getHigherTimeframe(interval);
    addLogEntry(`Syncing HTF Trend (${htfInterval.toUpperCase()})...`, 'system');
    
    const htfUrl = `${apiBase}/klines?symbol=${symbol}&interval=${htfInterval}&limit=150`;
    const htfRes = await fetch(htfUrl);
    const htfData = await htfRes.json();
    
    if (Array.isArray(htfData)) {
      htfCandlesData = htfData.map(item => ({
        time: item[0] / 1000,
        open: parseFloat(item[1]),
        high: parseFloat(item[2]),
        low: parseFloat(item[3]),
        close: parseFloat(item[4]),
        volume: parseFloat(item[5])
      }));
      smcLevelsHTF = calculateSMC(htfCandlesData);
    }
    
    if (candlesData.length === 0) {
      throw new Error("Received empty market data from Binance.");
    }
    
    candleSeries.setData(candlesData);
    
    const loader = document.getElementById('chart-loader');
    if (loader) loader.style.display = 'none';
    
    recalculateSMC();
    updateUIElements();
    
    addLogEntry(`Historical data sync successful. Loaded ${candlesData.length} candles.`, 'system');
    
    setupWebSocket(interval);
    
  } catch (err) {
    console.error("Fetch history failed:", err);
    addLogEntry(`History sync failed: ${err.message}`, 'bearish');
    const loaderText = document.querySelector('#chart-loader p');
    if (loaderText) {
      loaderText.innerHTML = `
        <span style="color: #ff007f; font-weight: bold;">Sync Error:</span> ${err.message}<br>
        <button onclick="window.location.reload()" style="margin-top: 10px; background-color: #ffd700; color: #000; border: none; padding: 4px 12px; border-radius: 4px; font-weight: bold; cursor: pointer;">Retry Connection</button>
      `;
    }
  }
}

// Recalculate indicators and plot elements
function recalculateSMC() {
  smcLevels = calculateSMC(candlesData);
  if (!smcLevels) return;
  
  // Set Markers for BOS / CHoCH Events
  if (showStructure) {
    const markers = [];
    
    smcLevels.breakEvents.forEach(evt => {
      markers.push({
        time: evt.time,
        position: evt.direction === 'bullish' ? 'aboveBar' : 'belowBar',
        color: evt.direction === 'bullish' ? '#00e5ff' : '#ff007f',
        shape: evt.direction === 'bullish' ? 'arrowUp' : 'arrowDown',
        text: `${evt.type}${evt.displacement ? ' (Disp)' : ''} ($${evt.price.toFixed(1)})`
      });
    });
    
    markers.sort((a, b) => a.time - b.time);
    candleSeries.setMarkers(markers);
  } else {
    candleSeries.setMarkers([]);
  }
  
  setTimeout(() => {
    drawSMCOverlays();
  }, 100);
}

// Websocket setup for real-time tick updates
function setupWebSocket(interval) {
  if (wsConnection) {
    wsConnection.close();
  }
  
  const statusText = document.getElementById('status-text');
  const statusDot = document.querySelector('.status-dot');
  
  statusText.textContent = "Connecting Live...";
  statusDot.className = "status-dot pulsing";
  
  const wsUrl = isFuturesSymbol(symbol)
    ? `wss://fstream.binance.com/market/ws/${symbol.toLowerCase()}@kline_${interval}`
    : `wss://stream.binance.com:9443/ws/${symbol.toLowerCase()}@kline_${interval}`;
  
  wsConnection = new WebSocket(wsUrl);
  
  wsConnection.onopen = () => {
    statusText.textContent = "Live Connected";
    statusDot.className = "status-dot active";
    addLogEntry(`WebSocket live feed active for ${symbolNames[symbol]} (${interval}).`, 'system');
  };
  
  let previousSignalVerdict = 'NEUTRAL';
  
  wsConnection.onmessage = async (event) => {
    const message = JSON.parse(event.data);
    const k = message.k;
    
    const livePrice = parseFloat(k.c);
    const openPrice = parseFloat(k.o);
    const highPrice = parseFloat(k.h);
    const lowPrice = parseFloat(k.l);
    const isClosed = k.x;
    const candleTime = k.t / 1000;
    
    updateLiveTicker(livePrice);
    
    const liveCandle = {
      time: candleTime,
      open: openPrice,
      high: highPrice,
      low: lowPrice,
      close: livePrice,
      volume: parseFloat(k.v)
    };
    
    candleSeries.update(liveCandle);
    
    // Update local dataset
    const lastIndex = candlesData.length - 1;
    if (candlesData[lastIndex] && candlesData[lastIndex].time === candleTime) {
      candlesData[lastIndex] = liveCandle;
    } else {
      if (isClosed) {
        candlesData.push(liveCandle);
        if (candlesData.length > 500) candlesData.shift();
        
        // Re-sync HTF Trend on candle close to keep it accurate
        const htfInterval = getHigherTimeframe(interval);
        try {
          const apiBase = isFuturesSymbol(symbol) ? 'https://fapi.binance.com/fapi/v1' : 'https://api.binance.com/api/v3';
          const htfUrl = `${apiBase}/klines?symbol=${symbol}&interval=${htfInterval}&limit=150`;
          const htfRes = await fetch(htfUrl);
          const htfData = await htfRes.json();
          if (Array.isArray(htfData)) {
            htfCandlesData = htfData.map(item => ({
              time: item[0] / 1000,
              open: parseFloat(item[1]),
              high: parseFloat(item[2]),
              low: parseFloat(item[3]),
              close: parseFloat(item[4]),
              volume: parseFloat(item[5])
            }));
            smcLevelsHTF = calculateSMC(htfCandlesData);
          }
        } catch (e) {
          console.warn("Could not sync HTF trend: ", e);
        }
      } else {
        candlesData[lastIndex] = liveCandle;
      }
    }
    
    // Track Simulated Trade status in real-time
    trackSimulatedTrade(livePrice, highPrice, lowPrice);
    
    smcLevels = calculateSMC(candlesData);
    if (smcLevels) {
      drawSMCOverlays();
      
      const sig = evaluateSignal(liveCandle, smcLevels);
      updateSignalGauge(sig);
      
      // Handle signal triggers on candle close
      if (isClosed && sig.verdict !== previousSignalVerdict) {
        const symbolLabel = symbolNames[symbol] || symbol;
        const notificationText = `SMC Signal Shift: ${sig.verdict} for ${symbolLabel} at $${livePrice.toFixed(2)}. Confluence: ${sig.score}% (SL: $${sig.sl.toFixed(2)} | TP1: $${sig.tp1.toFixed(2)} | TP2: $${sig.tp2.toFixed(2)})`;
        
        if ((sig.verdict.includes('BUY') || sig.verdict.includes('SELL')) && sig.score >= 60) {
          const typeColor = sig.verdict.includes('BUY') ? 'bullish' : 'bearish';
          const symbolIcon = sig.verdict.includes('BUY') ? '🟢' : '🔴';
          
          addLogEntry(`${symbolIcon} ${notificationText}`, typeColor);
          playSignalSound(typeColor);
          
          // Trigger persistent simulated trade setup
          triggerSimulatedTrade(sig);
          
          if (Notification.permission === 'granted') {
            new Notification(`${symbolIcon} AURUM SMC: ${sig.verdict}`, {
              body: `${symbolLabel} Entry: $${livePrice.toFixed(2)} | SL: $${sig.sl.toFixed(2)} | TP1: $${sig.tp1.toFixed(2)} | TP2: $${sig.tp2.toFixed(2)}`,
              icon: "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'><circle cx='12' cy='12' r='10' fill='gold'/></svg>"
            });
          }
        }
        previousSignalVerdict = sig.verdict;
      }
    }
  };
  
  wsConnection.onclose = () => {
    statusText.textContent = "Disconnected";
    statusDot.className = "status-dot";
    
    if (wsErrorCount >= 2) {
      activatePollingFallback(interval);
    } else {
      addLogEntry("WebSocket connection closed. Reconnecting in 5 seconds...", 'bearish');
      setTimeout(() => setupWebSocket(interval), 5000);
    }
  };
  
  wsConnection.onerror = (err) => {
    console.error("WS Error: ", err);
    wsErrorCount++;
    wsConnection.close();
  };
}

function activatePollingFallback(interval) {
  if (isPollingFallbackActive) return;
  isPollingFallbackActive = true;
  
  const statusText = document.getElementById('status-text');
  const statusDot = document.querySelector('.status-dot');
  
  statusText.textContent = "Live Polling";
  statusDot.className = "status-dot active";
  statusDot.style.backgroundColor = "var(--color-gold)";
  
  addLogEntry("⚠️ WebSocket failed repeatedly. Activating HTTP Polling Fallback (Pakistan ISP Safe Mode)...", 'gold');
  
  if (pollingInterval) clearInterval(pollingInterval);
  
  pollingInterval = setInterval(async () => {
    try {
      const apiBase = isFuturesSymbol(symbol) ? 'https://fapi.binance.com/fapi/v1' : 'https://api.binance.com/api/v3';
      const url = `${apiBase}/klines?symbol=${symbol}&interval=${interval}&limit=2`;
      const res = await fetch(url);
      const data = await res.json();
      if (!Array.isArray(data) || data.length === 0) return;
      
      const lastItem = data[data.length - 1];
      const livePrice = parseFloat(lastItem[4]);
      const openPrice = parseFloat(lastItem[1]);
      const highPrice = parseFloat(lastItem[2]);
      const lowPrice = parseFloat(lastItem[3]);
      const candleTime = lastItem[0] / 1000;
      
      updateLiveTicker(livePrice);
      
      const liveCandle = {
        time: candleTime,
        open: openPrice,
        high: highPrice,
        low: lowPrice,
        close: livePrice,
        volume: parseFloat(lastItem[5])
      };
      
      candleSeries.update(liveCandle);
      
      const lastIndex = candlesData.length - 1;
      if (candlesData[lastIndex] && candlesData[lastIndex].time === candleTime) {
        candlesData[lastIndex] = liveCandle;
      } else {
        candlesData.push(liveCandle);
        if (candlesData.length > 500) candlesData.shift();
        
        const htfInterval = getHigherTimeframe(interval);
        const htfUrl = `${apiBase}/klines?symbol=${symbol}&interval=${htfInterval}&limit=150`;
        const htfRes = await fetch(htfUrl);
        const htfData = await htfRes.json();
        if (Array.isArray(htfData)) {
          htfCandlesData = htfData.map(item => ({
            time: item[0] / 1000,
            open: parseFloat(item[1]),
            high: parseFloat(item[2]),
            low: parseFloat(item[3]),
            close: parseFloat(item[4]),
            volume: parseFloat(item[5])
          }));
          smcLevelsHTF = calculateSMC(htfCandlesData);
        }
      }
      
      trackSimulatedTrade(livePrice, highPrice, lowPrice);
      
      smcLevels = calculateSMC(candlesData);
      if (smcLevels) {
        drawSMCOverlays();
        const sig = evaluateSignal(liveCandle, smcLevels);
        updateSignalGauge(sig);
      }
    } catch (e) {
      console.warn("HTTP Polling tick failed: ", e);
    }
  }, 7000);
}

function stopPolling() {
  isPollingFallbackActive = false;
  if (pollingInterval) {
    clearInterval(pollingInterval);
    pollingInterval = null;
  }
}

// Live Ticker DOM updates
let lastPriceVal = 0;
function updateLiveTicker(price) {
  const priceEl = document.getElementById('live-price');
  const arrowEl = document.getElementById('price-arrow');
  
  if (!priceEl) return;
  
  priceEl.textContent = `$${price.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  
  if (lastPriceVal > 0) {
    if (price > lastPriceVal) {
      priceEl.className = "price-value bullish";
      arrowEl.className = "price-arrow-up";
      arrowEl.innerHTML = '<i data-lucide="trending-up"></i>';
    } else if (price < lastPriceVal) {
      priceEl.className = "price-value bearish";
      arrowEl.className = "price-arrow-down";
      arrowEl.innerHTML = '<i data-lucide="trending-down"></i>';
    }
    lucide.createImages();
  }
  
  lastPriceVal = price;
  
  // Calculate 24h change values
  if (candlesData.length > 50) {
    const initialPrice = candlesData[0].close;
    const change = ((price - initialPrice) / initialPrice) * 100;
    const changeEl = document.getElementById('24h-change');
    changeEl.textContent = `${change >= 0 ? '+' : ''}${change.toFixed(2)}%`;
    changeEl.className = `change-value ${change >= 0 ? 'up' : 'down'}`;
    
    // Daily high/low
    let high = price;
    let low = price;
    candlesData.slice(-24).forEach(c => {
      if (c.high > high) high = c.high;
      if (c.low < low) low = c.low;
    });
    
    document.getElementById('24h-hl').textContent = `$${low.toFixed(1)} / $${high.toFixed(1)}`;
  }
}

// Updates UI details cards
function updateUIElements() {
  if (!smcLevels) return;
  
  // 1. Structure Metrics Numbers
  const bullObCount = smcLevels.activeOBs.filter(o => o.active && o.type === 'bullish').length;
  const bearObCount = smcLevels.activeOBs.filter(o => o.active && o.type === 'bearish').length;
  const fvgCount = smcLevels.activeFVGs.filter(f => f.active).length;
  
  document.getElementById('metric-bull-ob').textContent = bullObCount;
  document.getElementById('metric-bear-ob').textContent = bearObCount;
  document.getElementById('metric-fvg').textContent = fvgCount;
  
  const trendEl = document.getElementById('metric-trend');
  trendEl.textContent = smcLevels.trend.toUpperCase();
  trendEl.className = `metric-val ${smcLevels.trend === 'bullish' ? 'bull-color' : smcLevels.trend === 'bearish' ? 'bear-color' : ''}`;
  
  // Update HTF Trend status header
  const htfTrendValue = document.getElementById('htf-trend-value');
  const htfLabel = document.getElementById('htf-label');
  if (htfTrendValue && smcLevelsHTF) {
    const htfInt = getHigherTimeframe(currentInterval);
    htfLabel.textContent = htfInt.toUpperCase();
    htfTrendValue.textContent = smcLevelsHTF.trend.toUpperCase();
    htfTrendValue.className = `change-value ${smcLevelsHTF.trend === 'bullish' ? 'up' : smcLevelsHTF.trend === 'bearish' ? 'down' : ''}`;
  }

  // 2. Active SMC Levels List
  const obListEl = document.getElementById('active-ob-list');
  const fvgListEl = document.getElementById('active-fvg-list');
  const sweepListEl = document.getElementById('active-sweep-list');
  
  obListEl.innerHTML = '';
  fvgListEl.innerHTML = '';
  sweepListEl.innerHTML = '';
  
  const activeOBs = smcLevels.activeOBs.filter(o => o.active);
  const activeFVGs = smcLevels.activeFVGs.filter(f => f.active);
  const recentSweeps = smcLevels.liquiditySweeps.slice(-5);
  
  if (activeOBs.length === 0) {
    obListEl.innerHTML = '<div class="empty-list-msg">No active order blocks detected.</div>';
  } else {
    activeOBs.forEach(ob => {
      const item = document.createElement('div');
      item.className = `zone-item ${ob.type === 'bullish' ? 'bullish' : 'bearish'}`;
      item.innerHTML = `
        <div class="zone-info">
          <span class="zone-name ${ob.type === 'bullish' ? 'bullish' : 'bearish'}">${ob.type === 'bullish' ? 'Bullish OB' : 'Bearish OB'}</span>
          <span class="zone-range">$${ob.bottom.toFixed(2)} - $${ob.top.toFixed(2)}</span>
        </div>
        <span class="zone-status ${ob.type === 'bullish' ? 'active' : 'bear-active'}">Active</span>
      `;
      obListEl.appendChild(item);
    });
  }
  
  if (activeFVGs.length === 0) {
    fvgListEl.innerHTML = '<div class="empty-list-msg">No unmitigated Fair Value Gaps.</div>';
  } else {
    activeFVGs.forEach(fvg => {
      const item = document.createElement('div');
      item.className = 'zone-item fvg';
      item.innerHTML = `
        <div class="zone-info">
          <span class="zone-name fvg">${fvg.type === 'bullish' ? '+ FVG' : '- FVG'}</span>
          <span class="zone-range">$${fvg.bottom.toFixed(2)} - $${fvg.top.toFixed(2)}</span>
        </div>
        <span class="zone-status unmitigated">Unmitigated</span>
      `;
      fvgListEl.appendChild(item);
    });
  }

  if (recentSweeps.length === 0) {
    sweepListEl.innerHTML = '<div class="empty-list-msg">No recent liquidity sweeps.</div>';
  } else {
    recentSweeps.reverse().forEach(sweep => {
      const item = document.createElement('div');
      item.className = `zone-item fvg`;
      item.style.borderLeftColor = 'var(--color-gold)';
      item.innerHTML = `
        <div class="zone-info">
          <span class="zone-name fvg" style="color: var(--color-gold);">${sweep.type === 'bullish' ? 'Bullish Sweep' : 'Bearish Sweep'}</span>
          <span class="zone-range">Level swept: $${sweep.price.toFixed(2)}</span>
        </div>
        <span class="zone-status" style="color: var(--color-gold); background-color: rgba(255, 215, 0, 0.08);">SWEPT</span>
      `;
      sweepListEl.appendChild(item);
    });
  }
}

// Updates the Trade Setup Card UI
function updateTradeSetupUI(sig) {
  const entryEl = document.getElementById('setup-entry');
  const slEl = document.getElementById('setup-sl');
  const tp1El = document.getElementById('setup-tp1');
  const tp2El = document.getElementById('setup-tp2');
  const tp3El = document.getElementById('setup-tp3');
  const rrBadge = document.getElementById('setup-rr');
  const statusBox = document.getElementById('setup-status-box');
  const statusText = document.getElementById('setup-status-text');

  if (!entryEl) return;

  if (activeTradeSetup) {
    // If there is an active running trade setup, display it
    const trade = activeTradeSetup;
    entryEl.textContent = `$${trade.entry.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    slEl.textContent = `$${trade.sl.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    tp1El.textContent = `$${trade.tp1.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    tp2El.textContent = `$${trade.tp2.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    tp3El.textContent = `$${trade.tp3.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    rrBadge.textContent = `${trade.rr.toFixed(1)}:1 R:R`;

    if (trade.verdict.includes('BUY')) {
      statusBox.className = 'setup-status-box active-long';
      statusText.textContent = `🟢 ACTIVE LONG: ${trade.status}`;
    } else {
      statusBox.className = 'setup-status-box active-short';
      statusText.textContent = `🔴 ACTIVE SHORT: ${trade.status}`;
    }
  } else if (sig && sig.verdict !== 'NEUTRAL' && sig.entry) {
    // Else, display the pending/calculated signal setup
    entryEl.textContent = `$${sig.entry.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    slEl.textContent = `$${sig.sl.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    tp1El.textContent = `$${sig.tp1.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    tp2El.textContent = `$${sig.tp2.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    tp3El.textContent = `$${sig.tp3.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    rrBadge.textContent = `${sig.rr.toFixed(1)}:1 R:R`;

    if (sig.verdict.includes('BUY')) {
      statusBox.className = 'setup-status-box';
      statusText.textContent = `🟢 PENDING BUY SIGNAL`;
    } else {
      statusBox.className = 'setup-status-box';
      statusText.textContent = `🔴 PENDING SELL SIGNAL`;
    }
  } else {
    // Reset values
    entryEl.textContent = '--';
    slEl.textContent = '--';
    tp1El.textContent = '--';
    tp2El.textContent = '--';
    tp3El.textContent = '--';
    rrBadge.textContent = '-- R:R';
    statusBox.className = 'setup-status-box';
    statusText.textContent = 'No active signal. Waiting for zone entry...';
  }
}

// Gauge and Signal Meter Update
function updateSignalGauge(sig) {
  const verdictEl = document.getElementById('signal-verdict');
  const explanationEl = document.getElementById('signal-explanation');
  const percentEl = document.getElementById('confluence-percent');
  const fillEl = document.getElementById('gauge-fill');
  
  if (!verdictEl) return;
  
  verdictEl.textContent = sig.verdict;
  explanationEl.textContent = sig.reason;
  percentEl.textContent = `${sig.score}%`;
  
  let colorClass = 'neutral';
  if (sig.verdict.includes('BUY')) colorClass = 'bullish';
  if (sig.verdict.includes('SELL')) colorClass = 'bearish';
  
  verdictEl.className = `verdict-text ${colorClass}`;
  fillEl.className = `gauge-fill ${colorClass}`;
  
  const scoreFactor = sig.score / 100;
  const dashOffset = 125.6 - (125.6 * scoreFactor);
  fillEl.style.strokeDashoffset = dashOffset;
  
  updateTradeSetupUI(sig);
  updateUIElements();
  updateEliteSignal(sig);
  updateAutoScalperUI();
  updateNextCandlePredictionUI();
}

function updateEliteSignal(sig) {
  const eliteBox = document.getElementById('elite-signal-box');
  if (!eliteBox) return;

  if (!sig || sig.verdict === 'NEUTRAL' || !smcLevels) {
    eliteBox.style.cursor = 'default';
    eliteBox.onclick = null;
    eliteBox.className = "elite-box idle";
    eliteBox.innerHTML = `
      <div class="elite-status">
        <i data-lucide="shield-check" class="elite-icon"></i>
        <span>Safe Mode Active</span>
      </div>
      <p class="elite-msg">Waiting for High-Probability Triple Confluence (HTF Trend + LQ Sweep + OB Entry in Discount/Premium)...</p>
    `;
    lucide.createImages();
    return;
  }

  const currentPrice = candlesData[candlesData.length - 1].close;
  const isBuy = sig.verdict.includes('BUY');
  const isSell = sig.verdict.includes('SELL');

  // Check confluences
  const htfAligned = smcLevelsHTF ? (smcLevelsHTF.trend === (isBuy ? 'bullish' : 'bearish')) : false;
  const isDiscount = currentPrice < smcLevels.pdRange.equilibrium;
  const isPremium = currentPrice > smcLevels.pdRange.equilibrium;
  const isCorrectRange = isBuy ? isDiscount : isPremium;

  const recentSweeps = smcLevels.liquiditySweeps.filter(s => {
    const idx = candlesData.findIndex(c => c.time === s.time);
    return idx >= candlesData.length - 5;
  });
  const hasSweep = isBuy ? recentSweeps.some(s => s.type === 'bullish') : recentSweeps.some(s => s.type === 'bearish');

  const activeOBs = smcLevels.activeOBs.filter(o => o.active && o.type === (isBuy ? 'bullish' : 'bearish'));
  const inOB = activeOBs.some(ob => currentPrice >= ob.bottom && currentPrice <= ob.top);
  const activeFVGs = smcLevels.activeFVGs.filter(f => f.active && f.type === (isBuy ? 'bullish' : 'bearish'));
  const inFVG = activeFVGs.some(fvg => currentPrice >= fvg.bottom && currentPrice <= fvg.top);
  const inZone = inOB || inFVG;

  const lastEmaIndex = smcLevels.ema50.length - 1;
  const correctEma = (lastEmaIndex >= 0 && smcLevels.ema50[lastEmaIndex]) ?
    (isBuy ? currentPrice > smcLevels.ema50[lastEmaIndex] : currentPrice < smcLevels.ema50[lastEmaIndex]) : false;

  // Elite Opportunity conditions
  const isElite = htfAligned && isCorrectRange && (hasSweep || inZone) && sig.score >= 55;

  if (isElite) {
    const accuracy = Math.min(96, 88 + (htfAligned ? 3 : 0) + (hasSweep ? 3 : 0) + (inOB ? 2 : 0) + (isCorrectRange ? 2 : 0));
    const badgeClass = isBuy ? 'pass' : 'pass-sell';
    
    eliteBox.className = `elite-box ${isBuy ? 'active-buy' : 'active-sell'}`;
    eliteBox.innerHTML = `
      <div class="elite-status">
        <i data-lucide="zap" class="elite-icon"></i>
        <span>${isBuy ? 'ELITE BUY OPPORTUNITY' : 'ELITE SELL OPPORTUNITY'}</span>
      </div>
      <p class="elite-msg" style="color: var(--text-primary); font-weight: bold; font-size: 0.85rem; margin-bottom: 8px;">
        High-Prob Trade (Est. Accuracy: ${accuracy}%)
      </p>
      <div class="elite-confluences-list">
        <span class="elite-conf-badge ${badgeClass}">HTF ALIGNED</span>
        <span class="elite-conf-badge ${badgeClass}">${isBuy ? 'DISCOUNT PRICE' : 'PREMIUM PRICE'}</span>
        <span class="elite-conf-badge ${badgeClass}">${hasSweep ? 'LQ SWEEP ✅' : 'ZONE CONFIRM ✅'}</span>
        <span class="elite-conf-badge ${badgeClass}">${correctEma ? 'EMA50 CONFIRM' : 'MOMENTUM'}</span>
      </div>
      <div class="elite-setup-details">
        <div class="elite-setup-row">
          <span class="elite-setup-lbl">Direction:</span>
          <span class="elite-setup-val ${isBuy ? 'buy' : 'sell'}">${isBuy ? 'LONG (BUY)' : 'SHORT (SELL)'}</span>
        </div>
        <div class="elite-setup-row">
          <span class="elite-setup-lbl">Entry Trigger:</span>
          <span class="elite-setup-val">$${sig.entry.toFixed(2)}</span>
        </div>
        <div class="elite-setup-row">
          <span class="elite-setup-lbl">Stop Loss:</span>
          <span class="elite-setup-val" style="color: var(--color-bearish);">$${sig.sl.toFixed(2)}</span>
        </div>
        <div class="elite-setup-row">
          <span class="elite-setup-lbl">Take Profit:</span>
          <span class="elite-setup-val" style="color: var(--color-bullish);">$${sig.tp2.toFixed(2)}</span>
        </div>
      </div>
      <p class="elite-msg" style="font-size: 0.65rem; color: var(--text-muted); margin-top: 8px;">
        Institutional confluences aligned. Click to copy levels!
      </p>
    `;
    
    eliteBox.style.cursor = 'pointer';
    eliteBox.onclick = () => {
      const textToCopy = `Asset: ${symbolNames[symbol]} | Direction: ${isBuy ? 'LONG' : 'SHORT'} | Entry: $${sig.entry.toFixed(2)} | SL: $${sig.sl.toFixed(2)} | TP: $${sig.tp2.toFixed(2)}`;
      navigator.clipboard.writeText(textToCopy);
      addLogEntry("📋 Copy to clipboard successful: Trade setup details copied!", 'gold');
    };
    
    // Auto-Scalper Integration
    if (!activeTradeSetup) {
      triggerAutoScalperTrade(sig);
    }
  } else {
    eliteBox.style.cursor = 'default';
    eliteBox.onclick = null;
    eliteBox.className = "elite-box idle";
    eliteBox.innerHTML = `
      <div class="elite-status">
        <i data-lucide="shield-check" class="elite-icon"></i>
        <span>Safe Mode Active</span>
      </div>
      <p class="elite-msg">Waiting for High-Probability Triple Confluence (HTF Trend + LQ Sweep + OB Entry in Discount/Premium)...</p>
    `;
  }
  lucide.createImages();
}

function triggerAutoScalperTrade(sig) {
  if (activeTradeSetup) return;
  
  const tradeId = `auto_${Date.now()}`;
  activeTradeSetup = {
    id: tradeId,
    symbol: symbol,
    verdict: sig.verdict,
    timeframe: currentInterval,
    entry: sig.entry,
    sl: sig.sl,
    tp1: sig.tp1,
    tp2: sig.tp2,
    tp3: sig.tp3,
    rr: sig.rr,
    time: new Date().toISOString(),
    status: 'ACTIVE',
    isAuto: true
  };
  
  localStorage.setItem('activeTradeSetup', JSON.stringify(activeTradeSetup));
  
  fetch('/api/signals/log', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(activeTradeSetup)
  })
  .then(res => res.json())
  .then(() => fetchAndRenderHistory())
  .catch(err => console.error("Error logging auto trade:", err));

  addLogEntry(`🤖 [AUTO-SCALPER] Open position: ${sig.verdict} on ${symbol} @ $${sig.entry.toFixed(2)}`, 'gold');
  playSignalSound(sig.verdict.includes('BUY') ? 'bullish' : 'bearish');
  updateAutoScalperUI();
}

function getPKTTime(dateStr) {
  if (!dateStr) return '--:--:--';
  try {
    const d = new Date(dateStr);
    return d.toLocaleTimeString('en-US', { timeZone: 'Asia/Karachi', hour: '2-digit', minute: '2-digit', second: '2-digit' }) + " PKT";
  } catch(e) {
    return '--:--:--';
  }
}

function updateAutoScalperUI() {
  const botBadge = document.getElementById('bot-badge');
  const botBox = document.getElementById('auto-scalper-box');
  if (!botBox || !botBadge) return;

  if (activeTradeSetup && activeTradeSetup.isAuto) {
    const trade = activeTradeSetup;
    const isBuy = trade.verdict.includes('BUY');
    const currentPrice = candlesData.length > 0 ? candlesData[candlesData.length - 1].close : trade.entry;
    
    let floatR = 0;
    if (isBuy) {
      floatR = (currentPrice - trade.entry) / (trade.entry - trade.sl);
    } else {
      floatR = (trade.entry - currentPrice) / (trade.sl - trade.entry);
    }

    botBadge.textContent = "RUNNING";
    botBadge.className = "badge bot-badge active";

    botBox.innerHTML = `
      <div class="bot-trade-active">
        <div style="font-weight: bold; color: ${isBuy ? 'var(--color-bullish)' : 'var(--color-bearish)'}; font-size: 0.74rem; display: flex; justify-content: space-between; margin-bottom: 4px;">
          <span>🤖 SCALPING ${isBuy ? 'LONG' : 'SHORT'}</span>
          <span>Floating: ${floatR >= 0 ? '+' : ''}${floatR.toFixed(2)}R</span>
        </div>
        <table class="bot-metrics-table">
          <tr class="bot-metrics-row">
            <span class="bot-metrics-lbl">Asset:</span>
            <span class="bot-metrics-val">${symbolNames[trade.symbol] ? symbolNames[trade.symbol].split(' ')[0] : trade.symbol}</span>
          </tr>
          <tr class="bot-metrics-row">
            <span class="bot-metrics-lbl">Open Price:</span>
            <span class="bot-metrics-val">$${trade.entry.toFixed(2)}</span>
          </tr>
          <tr class="bot-metrics-row">
            <span class="bot-metrics-lbl">Open Time:</span>
            <span class="bot-metrics-val" style="color: var(--color-gold);">${getPKTTime(trade.time)}</span>
          </tr>
          <tr class="bot-metrics-row">
            <span class="bot-metrics-lbl">Stop Loss:</span>
            <span class="bot-metrics-val" style="color: var(--color-bearish);">$${trade.sl.toFixed(2)}</span>
          </tr>
          <tr class="bot-metrics-row">
            <span class="bot-metrics-lbl">Target (TP2):</span>
            <span class="bot-metrics-val" style="color: var(--color-bullish);">$${trade.tp2.toFixed(2)}</span>
          </tr>
        </table>
      </div>
    `;
  } else {
    botBadge.textContent = "STANDBY";
    botBadge.className = "badge bot-badge standby";

    let lastTrade = null;
    try {
      const savedLast = localStorage.getItem('lastAutoTrade');
      if (savedLast) lastTrade = JSON.parse(savedLast);
    } catch(e) {}

    if (lastTrade) {
      const isBuy = lastTrade.verdict.includes('BUY');
      const isWin = lastTrade.rResult > 0;
      const outcomeText = isWin ? `PROFIT (${lastTrade.status})` : `LOSS (${lastTrade.status})`;
      const outcomeColor = isWin ? 'var(--color-bullish)' : 'var(--color-bearish)';

      botBox.innerHTML = `
        <div class="bot-trade-completed">
          <div style="font-weight: 700; color: ${outcomeColor}; font-size: 0.74rem; display: flex; justify-content: space-between; margin-bottom: 4px;">
            <span>🤖 LAST SCALP RESULT</span>
            <span>${outcomeText}</span>
          </div>
          <table class="bot-metrics-table">
            <tr class="bot-metrics-row">
              <span class="bot-metrics-lbl">Direction:</span>
              <span class="bot-metrics-val" style="color: ${isBuy ? 'var(--color-bullish)' : 'var(--color-bearish)'};">${isBuy ? 'LONG (BUY)' : 'SHORT (SELL)'}</span>
            </tr>
            <tr class="bot-metrics-row">
              <span class="bot-metrics-lbl">Open Price:</span>
              <span class="bot-metrics-val">$${lastTrade.entry.toFixed(2)}</span>
            </tr>
            <tr class="bot-metrics-row">
              <span class="bot-metrics-lbl">Close Price:</span>
              <span class="bot-metrics-val" style="color: ${outcomeColor};">$${lastTrade.exitPrice ? lastTrade.exitPrice.toFixed(2) : '--'}</span>
            </tr>
            <tr class="bot-metrics-row">
              <span class="bot-metrics-lbl">Open Time:</span>
              <span class="bot-metrics-val">${getPKTTime(lastTrade.time)}</span>
            </tr>
            <tr class="bot-metrics-row">
              <span class="bot-metrics-lbl">Close Time:</span>
              <span class="bot-metrics-val" style="color: var(--color-gold);">${getPKTTime(lastTrade.exitTime)}</span>
            </tr>
            <tr class="bot-metrics-row">
              <span class="bot-metrics-lbl">Net Profit/Loss:</span>
              <span class="bot-metrics-val" style="color: ${outcomeColor};">${lastTrade.rResult >= 0 ? '+' : ''}${lastTrade.rResult.toFixed(2)}R</span>
            </tr>
          </table>
        </div>
      `;
    } else {
      botBox.innerHTML = `<div class="empty-list-msg">Waiting for Elite Signal trigger...</div>`;
    }
  }
}

// Next Candle Direction Predictor Engine
function calculateNextCandlePrediction(candles) {
  if (!candles || candles.length < 10) {
    return { verdict: 'NEUTRAL', bullishProb: 50, bearishProb: 50, signals: [] };
  }

  const current = candles[candles.length - 1];
  const prev = candles[candles.length - 2];
  const prev2 = candles[candles.length - 3];

  let bullScore = 0;
  let bearScore = 0;
  const reasons = [];

  // Helper local functions for RSI and EMA
  function calcEMA(data, period) {
    const k = 2 / (period + 1);
    let ema = [];
    let prevEma = data[0].close;
    ema.push(prevEma);
    for (let i = 1; i < data.length; i++) {
      const curEma = data[i].close * k + prevEma * (1 - k);
      ema.push(curEma);
      prevEma = curEma;
    }
    return ema;
  }

  function calcRSI(data, period) {
    let rsi = Array(data.length).fill(50);
    if (data.length <= period) return rsi;
    let gains = 0;
    let losses = 0;
    for (let i = 1; i <= period; i++) {
      const diff = data[i].close - data[i-1].close;
      if (diff > 0) gains += diff;
      else losses -= diff;
    }
    let avgGain = gains / period;
    let avgLoss = losses / period;
    rsi[period] = avgLoss === 0 ? 100 : 100 - (100 / (1 + (avgGain / avgLoss)));
    for (let i = period + 1; i < data.length; i++) {
      const diff = data[i].close - data[i-1].close;
      avgGain = ((avgGain * (period - 1)) + (diff > 0 ? diff : 0)) / period;
      avgLoss = ((avgLoss * (period - 1)) + (diff < 0 ? -diff : 0)) / period;
      rsi[i] = avgLoss === 0 ? 100 : 100 - (100 / (1 + (avgGain / avgLoss)));
    }
    return rsi;
  }

  // 1. Short-term EMA Trend (9 vs 21 EMA)
  const ema9 = calcEMA(candles, 9);
  const ema21 = calcEMA(candles, 21);
  const lastEma9 = ema9[ema9.length - 1];
  const lastEma21 = ema21[ema21.length - 1];

  if (lastEma9 && lastEma21) {
    if (lastEma9 > lastEma21) {
      bullScore += 25;
      reasons.push({ name: 'Short Trend (9/21 EMA)', state: 'BULLISH', pass: true });
    } else {
      bearScore += 25;
      reasons.push({ name: 'Short Trend (9/21 EMA)', state: 'BEARISH', pass: false });
    }
  }

  // 2. Relative Strength Index (RSI 14) Momentum
  const rsi = calcRSI(candles, 14);
  const lastRsi = rsi[rsi.length - 1];
  const prevRsi = rsi[rsi.length - 2];

  if (lastRsi && prevRsi) {
    if (lastRsi > prevRsi) {
      bullScore += 25;
      reasons.push({ name: 'RSI Momentum (14)', state: 'RISING ↗️', pass: true });
    } else {
      bearScore += 25;
      reasons.push({ name: 'RSI Momentum (14)', state: 'FALLING ↘️', pass: false });
    }
  }

  // 3. Heikin-Ashi Candle State (Color continuity filtering)
  const haClose = (current.open + current.high + current.low + current.close) / 4;
  const prevHaClose = (prev.open + prev.high + prev.low + prev.close) / 4;
  const prevHaOpen = (prev.open + prev.close) / 2;
  const haOpen = (prevHaOpen + prevHaClose) / 2;

  const haColor = haClose > haOpen ? 'green' : 'red';
  if (haColor === 'green') {
    bullScore += 35;
    reasons.push({ name: 'Heikin-Ashi Trend', state: 'GREEN 🟢', pass: true });
  } else {
    bearScore += 35;
    reasons.push({ name: 'Heikin-Ashi Trend', state: 'RED 🔴', pass: false });
  }

  // 4. Current Candle Close position (Inside High-Low range)
  const range = current.high - current.low;
  const closePosition = range > 0 ? (current.close - current.low) / range : 0.5;
  if (closePosition > 0.6) {
    bullScore += 15;
    reasons.push({ name: 'Candle Close Bias', state: 'TOP RANGE', pass: true });
  } else if (closePosition < 0.4) {
    bearScore += 15;
    reasons.push({ name: 'Candle Close Bias', state: 'BOTTOM RANGE', pass: false });
  } else {
    reasons.push({ name: 'Candle Close Bias', state: 'MID RANGE', pass: null });
  }

  // Normalize
  const total = bullScore + bearScore;
  let bullishProb = 50;
  let bearishProb = 50;
  if (total > 0) {
    bullishProb = Math.round((bullScore / total) * 100);
    bearishProb = 100 - bullishProb;
  }

  let verdict = 'NEUTRAL';
  if (bullishProb >= 58) verdict = 'GREEN CANDLE';
  else if (bearishProb >= 58) verdict = 'RED CANDLE';

  return { verdict, bullishProb, bearishProb, signals: reasons };
}

function updateNextCandlePredictionUI() {
  const verdictEl = document.getElementById('predictor-verdict');
  const confidenceEl = document.getElementById('predictor-confidence');
  const fillEl = document.getElementById('prob-fill');
  const bullLabel = document.getElementById('bullish-prob-label');
  const bearLabel = document.getElementById('bearish-prob-label');
  const reasonsListEl = document.getElementById('predictor-reasons-list');

  if (!verdictEl || !reasonsListEl || candlesData.length < 10) return;

  const pred = calculateNextCandlePrediction(candlesData);

  verdictEl.textContent = pred.verdict;
  
  if (pred.verdict === 'GREEN CANDLE') {
    verdictEl.className = "verdict-text bullish";
    confidenceEl.textContent = `Expected next candle is Bullish (${pred.bullishProb}% probability)`;
  } else if (pred.verdict === 'RED CANDLE') {
    verdictEl.className = "verdict-text bearish";
    confidenceEl.textContent = `Expected next candle is Bearish (${pred.bearishProb}% probability)`;
  } else {
    verdictEl.className = "verdict-text neutral";
    confidenceEl.textContent = "Equilibrium range. Next candle color uncertain.";
  }

  // Update progress bar
  fillEl.style.width = `${pred.bullishProb}%`;
  bullLabel.textContent = `${pred.bullishProb}% Green`;
  bearLabel.textContent = `${pred.bearishProb}% Red`;

  // Render reasoning rows
  reasonsListEl.innerHTML = '';
  pred.signals.forEach(sig => {
    let colorClass = 'neutral';
    if (sig.pass === true) colorClass = 'bull';
    else if (sig.pass === false) colorClass = 'bear';

    const row = document.createElement('div');
    row.className = 'pred-row';
    row.innerHTML = `
      <span class="pred-lbl">${sig.name}</span>
      <span class="pred-val ${colorClass}">${sig.state}</span>
    `;
    reasonsListEl.appendChild(row);
  });
}

// --- TRADE SIMULATION BACKEND PERSISTENCE ---

function triggerSimulatedTrade(sig) {
  if (activeTradeSetup) {
    // If signal flips opposite, close the active trade first
    if (!activeTradeSetup.verdict.includes(sig.verdict.split(' ')[0])) {
      closeActiveTradeDueToSignalFlip(sig.entry);
    } else {
      return; // Already running same direction trade
    }
  }

  const tradeId = `trade_${Date.now()}`;
  activeTradeSetup = {
    id: tradeId,
    symbol: symbol,
    verdict: sig.verdict,
    timeframe: currentInterval,
    entry: sig.entry,
    sl: sig.sl,
    tp1: sig.tp1,
    tp2: sig.tp2,
    tp3: sig.tp3,
    rr: sig.rr,
    time: new Date().toISOString(),
    status: 'ACTIVE'
  };

  localStorage.setItem('activeTradeSetup', JSON.stringify(activeTradeSetup));
  
  // Post setup to Express backend
  fetch('/api/signals/log', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(activeTradeSetup)
  })
  .then(res => res.json())
  .then(() => fetchAndRenderHistory())
  .catch(err => console.error("Error logging trade:", err));

  addLogEntry(`🚀 Simulated ${sig.verdict} trade triggered at $${sig.entry.toFixed(2)}. SL: $${sig.sl.toFixed(2)} | TP2: $${sig.tp2.toFixed(2)}`, 'system');
}

function trackSimulatedTrade(currentPrice, highPrice, lowPrice) {
  if (!activeTradeSetup) return;
  const trade = activeTradeSetup;
  
  if (trade.symbol !== symbol) return;

  let triggeredSL = false;
  let triggeredTP1 = false;
  let triggeredTP2 = false;
  let triggeredTP3 = false;

  if (trade.verdict.includes('BUY')) {
    if (lowPrice <= trade.sl) triggeredSL = true;
    if (highPrice >= trade.tp3) triggeredTP3 = true;
    else if (highPrice >= trade.tp2) triggeredTP2 = true;
    else if (highPrice >= trade.tp1) triggeredTP1 = true;
  } else if (trade.verdict.includes('SELL')) {
    if (highPrice >= trade.sl) triggeredSL = true;
    if (lowPrice <= trade.tp3) triggeredTP3 = true;
    else if (lowPrice <= trade.tp2) triggeredTP2 = true;
    else if (lowPrice <= trade.tp1) triggeredTP1 = true;
  }

  const nowStr = new Date().toISOString();

  if (triggeredSL) {
    trade.status = 'SL';
    trade.exitPrice = trade.sl;
    trade.exitTime = nowStr;
    trade.rResult = -1.0; // Loss is exactly 1R risk

    addLogEntry(`🔴 Trade hit SL: ${trade.verdict} closed at $${trade.sl.toFixed(2)} (-1.0R)`, 'bearish');
    playSignalSound('bearish');
    
    updateTradeOnBackend(trade);
    if (trade.isAuto) {
      localStorage.setItem('lastAutoTrade', JSON.stringify(trade));
      updateAutoScalperUI();
    }
    activeTradeSetup = null;
    localStorage.removeItem('activeTradeSetup');
  } 
  else if (triggeredTP3) {
    trade.status = 'TP3';
    trade.exitPrice = trade.tp3;
    trade.exitTime = nowStr;
    trade.rResult = trade.rr * 1.5; // Final target achieved

    addLogEntry(`🎯 Trade hit TP3! Fully closed at $${trade.tp3.toFixed(2)} (+${trade.rResult.toFixed(1)}R)`, 'bullish');
    playSignalSound('bullish');

    updateTradeOnBackend(trade);
    if (trade.isAuto) {
      localStorage.setItem('lastAutoTrade', JSON.stringify(trade));
      updateAutoScalperUI();
    }
    activeTradeSetup = null;
    localStorage.removeItem('activeTradeSetup');
  } 
  else if (triggeredTP2 && trade.status !== 'TP2' && trade.status !== 'TP1') {
    trade.status = 'TP2';
    trade.rResult = trade.rr;
    
    // Trail SL to entry (Break-Even)
    trade.sl = trade.entry;
    
    addLogEntry(`🟢 Trade hit TP2: Closed partial profit at $${trade.tp2.toFixed(2)} (+${trade.rr.toFixed(1)}R). SL trailed to Break-Even.`, 'bullish');
    
    updateTradeOnBackend(trade);
    localStorage.setItem('activeTradeSetup', JSON.stringify(trade));
    if (trade.isAuto) updateAutoScalperUI();
  } 
  else if (triggeredTP1 && trade.status === 'ACTIVE') {
    trade.status = 'TP1';
    trade.rResult = 1.0;
    
    addLogEntry(`🟢 Trade hit TP1 at $${trade.tp1.toFixed(2)} (+1.0R). Trailing targets...`, 'bullish');
    
    updateTradeOnBackend(trade);
    localStorage.setItem('activeTradeSetup', JSON.stringify(trade));
    if (trade.isAuto) updateAutoScalperUI();
  }
}

function closeActiveTradeDueToSignalFlip(currentPrice) {
  const trade = activeTradeSetup;
  trade.status = 'CLOSED';
  trade.exitPrice = currentPrice;
  trade.exitTime = new Date().toISOString();
  
  let rResult = 0;
  if (trade.verdict.includes('BUY')) {
    rResult = (currentPrice - trade.entry) / (trade.entry - trade.sl);
  } else {
    rResult = (trade.entry - currentPrice) / (trade.sl - trade.entry);
  }
  
  trade.rResult = Math.max(-1.0, Math.min(trade.rr * 1.5, rResult));
  
  addLogEntry(`⚠️ Signal flip! Closing active ${trade.verdict} at $${currentPrice.toFixed(2)} (${trade.rResult >= 0 ? '+' : ''}${trade.rResult.toFixed(2)}R)`, 'system');
  
  updateTradeOnBackend(trade);
  if (trade.isAuto) {
    localStorage.setItem('lastAutoTrade', JSON.stringify(trade));
    updateAutoScalperUI();
  }
  activeTradeSetup = null;
  localStorage.removeItem('activeTradeSetup');
}

function updateTradeOnBackend(trade) {
  fetch('/api/signals/update', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: trade.id,
      status: trade.status,
      exitPrice: trade.exitPrice,
      exitTime: trade.exitTime,
      rResult: trade.rResult
    })
  })
  .then(res => res.json())
  .then(() => fetchAndRenderHistory())
  .catch(err => console.error("Error updating trade:", err));
}

function fetchAndRenderHistory() {
  fetch('/api/signals/history')
  .then(res => res.json())
  .then(data => {
    if (data && Array.isArray(data.trades)) {
      renderStats(data.trades);
      renderTable(data.trades);
    }
  })
  .catch(err => console.error("Error loading performance history:", err));
}

function renderStats(trades) {
  const completed = trades.filter(t => t.status !== 'ACTIVE');
  const wins = completed.filter(t => t.rResult > 0).length;
  
  const winRate = completed.length > 0 ? Math.round((wins / completed.length) * 100) : 0;
  const netProfit = trades.reduce((sum, t) => sum + t.rResult, 0);
  
  const grossProfit = completed.filter(t => t.rResult > 0).reduce((sum, t) => sum + t.rResult, 0);
  const grossLoss = Math.abs(completed.filter(t => t.rResult < 0).reduce((sum, t) => sum + t.rResult, 0));
  const profitFactor = grossLoss > 0 ? (grossProfit / grossLoss) : (grossProfit > 0 ? Infinity : 0);
  
  document.getElementById('perf-winrate').textContent = `${winRate}%`;
  document.getElementById('perf-winrate').className = `perf-val ${winRate >= 50 ? 'up' : 'down'}`;
  
  document.getElementById('perf-profit').textContent = `${netProfit >= 0 ? '+' : ''}${netProfit.toFixed(1)}R`;
  document.getElementById('perf-profit').className = `perf-val ${netProfit >= 0 ? 'up' : 'down'}`;
  
  document.getElementById('perf-total').textContent = completed.length;
  document.getElementById('perf-factor').textContent = profitFactor === Infinity ? 'MAX' : profitFactor.toFixed(2);
  document.getElementById('perf-factor').className = `perf-val ${profitFactor >= 1.0 ? 'up' : 'down'}`;
}

function renderTable(trades) {
  const tbody = document.getElementById('perf-table-body');
  if (!tbody) return;
  
  tbody.innerHTML = '';
  
  if (trades.length === 0) {
    tbody.innerHTML = `<tr><td colspan="4" class="empty-list-msg">No trades completed yet.</td></tr>`;
    return;
  }
  
  // Render last 8 trades
  trades.slice(-8).reverse().forEach(t => {
    const tr = document.createElement('tr');
    
    // Parse time
    const d = new Date(t.time);
    const timeStr = `${d.getMonth() + 1}/${d.getDate()} ${d.toTimeString().split(' ')[0].slice(0, 5)}`;
    
    // Outcome style
    let badgeClass = 'active-badge';
    if (t.status === 'SL') badgeClass = 'sl';
    else if (t.status.includes('TP')) badgeClass = 'tp';
    else if (t.status === 'CLOSED') badgeClass = 'closed';
    
    const outcomeLabel = t.status === 'ACTIVE' ? 'ACTIVE' : `${t.status} (${t.rResult >= 0 ? '+' : ''}${t.rResult.toFixed(1)}R)`;
    
    tr.innerHTML = `
      <td>${timeStr}</td>
      <td style="color: ${t.verdict.includes('BUY') ? 'var(--color-bullish)' : 'var(--color-bearish)'}; font-weight: 700;">${t.verdict}</td>
      <td style="font-family: var(--font-mono);">$${t.entry.toFixed(1)} &rarr; ${t.exitPrice ? '$' + t.exitPrice.toFixed(1) : '--'}</td>
      <td><span class="outcome-badge ${badgeClass}">${outcomeLabel}</span></td>
    `;
    tbody.appendChild(tr);
  });
}

// Event Listeners setup
function setupUIListeners() {
  // Timeframe selector buttons
  const tfButtons = document.querySelectorAll('.tf-btn');
  tfButtons.forEach(btn => {
    btn.addEventListener('click', (e) => {
      tfButtons.forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      
      currentInterval = btn.getAttribute('data-interval');
      document.getElementById('signal-timeframe').textContent = currentInterval.toUpperCase();
      document.getElementById('chart-interval-badge').textContent = `${currentInterval.toUpperCase()} Chart`;
      
      fetchHistory(currentInterval);
    });
  });
  
  // Chart indicators toggle switches
  document.getElementById('toggle-ob').addEventListener('click', (e) => {
    showOB = !showOB;
    e.target.classList.toggle('active');
    drawSMCOverlays();
  });
  
  document.getElementById('toggle-fvg').addEventListener('click', (e) => {
    showFVG = !showFVG;
    e.target.classList.toggle('active');
    drawSMCOverlays();
  });
  
  document.getElementById('toggle-structure').addEventListener('click', (e) => {
    showStructure = !showStructure;
    e.target.classList.toggle('active');
    recalculateSMC();
  });

  document.getElementById('toggle-sweeps').addEventListener('click', (e) => {
    showSweeps = !showSweeps;
    e.target.classList.toggle('active');
    drawSMCOverlays();
  });
  
  document.getElementById('toggle-pd').addEventListener('click', (e) => {
    showPD = !showPD;
    e.target.classList.toggle('active');
    drawSMCOverlays();
  });

  document.getElementById('toggle-sr').addEventListener('click', (e) => {
    showSR = !showSR;
    e.target.classList.toggle('active');
    drawSMCOverlays();
  });
  
  // Symbol Selector dropdown
  const symbolSelect = document.getElementById('symbol-select');
  if (symbolSelect) {
    symbolSelect.addEventListener('change', () => {
      symbol = symbolSelect.value;
      
      const tickerLabel = document.querySelector('.ticker-card .ticker-label');
      if (tickerLabel && symbolNames[symbol]) {
        tickerLabel.textContent = symbolNames[symbol];
      }
      
      const chartTitleSpan = document.querySelector('.chart-title h2');
      if (chartTitleSpan && symbolNames[symbol]) {
        const typeLabel = isFuturesSymbol(symbol) ? 'Futures' : 'Spot';
        const base = symbol.endsWith('USDT') ? symbol.replace('USDT', '') : symbol;
        const match = symbolNames[symbol].match(/\(([^)]+)\)/);
        let assetName = match ? match[1] : symbolNames[symbol];
        assetName = assetName.replace(' Spot', '').replace(' Futures', '');
        chartTitleSpan.innerHTML = `${assetName} ${typeLabel} <span>(${base}/USDT)</span>`;
      }
      
      fetchHistory(currentInterval);
    });
  }

  // Fundamental Bias dropdown
  const biasSelect = document.getElementById('bias-select');
  if (biasSelect) {
    biasSelect.addEventListener('change', () => {
      fundamentalBias = biasSelect.value;
      addLogEntry(`🤖 [FUNDAMENTALS] Bias updated to: ${fundamentalBias}`, 'gold');
      
      // Force instant UI refresh if live feed has data
      if (candlesData.length > 0 && smcLevels) {
        const liveCandle = candlesData[candlesData.length - 1];
        const sig = evaluateSignal(liveCandle, smcLevels);
        updateSignalGauge(sig);
      }
    });
  }

  // Notification Permission Request
  const btnNotify = document.getElementById('btn-request-notifications');
  if (btnNotify) {
    btnNotify.addEventListener('click', () => {
      if (!("Notification" in window)) {
        addLogEntry("This browser does not support desktop notifications.", "bearish");
        return;
      }
      
      if (Notification.permission === "granted") {
        addLogEntry("Desktop alerts are already enabled.", "system");
        btnNotify.className = "notify-btn enabled";
        btnNotify.innerHTML = '<i data-lucide="bell"></i>';
        lucide.createImages();
        return;
      }
      
      Notification.requestPermission().then(permission => {
        if (permission === "granted") {
          addLogEntry("Desktop notification alerts enabled successfully!", "bullish");
          btnNotify.className = "notify-btn enabled";
          btnNotify.innerHTML = '<i data-lucide="bell"></i>';
          new Notification("AURUM SMC Alert Engine", {
            body: "Desktop alerts are now active.",
            icon: "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'><circle cx='12' cy='12' r='10' fill='green'/></svg>"
          });
        } else {
          addLogEntry("Desktop notifications permission denied.", "bearish");
          btnNotify.className = "notify-btn";
          btnNotify.innerHTML = '<i data-lucide="bell-off"></i>';
        }
        lucide.createImages();
      });
    });

    if (Notification.permission === "granted") {
      btnNotify.className = "notify-btn enabled";
      btnNotify.innerHTML = '<i data-lucide="bell"></i>';
    }
  }

  // Clear Event Logs button
  document.getElementById('clear-log-btn').addEventListener('click', () => {
    const container = document.getElementById('event-log-container');
    container.innerHTML = `
      <div class="log-entry system">
        <span class="log-time">${new Date().toTimeString().split(' ')[0]}</span>
        <span class="log-msg">Logs cleared. Monitoring SMC stream...</span>
      </div>
    `;
  });

  // Reset Performance stats button
  document.getElementById('reset-performance-btn').addEventListener('click', () => {
    if (confirm("Are you sure you want to clear your trading simulator history?")) {
      fetch('/api/signals/clear', { method: 'POST' })
      .then(res => res.json())
      .then(() => {
        addLogEntry("Performance stats reset.", "system");
        fetchAndRenderHistory();
      })
      .catch(err => console.error("Error clearing history:", err));
    }
  });
}

// App Initialization
window.addEventListener('DOMContentLoaded', () => {
  if (typeof lucide !== 'undefined' && lucide.createImages) {
    lucide.createImages();
  }
  
  // Load simulated trade from storage if it exists
  const saved = localStorage.getItem('activeTradeSetup');
  if (saved) {
    try {
      activeTradeSetup = JSON.parse(saved);
      addLogEntry(`Synchronized active simulated trade: ${activeTradeSetup.verdict} on ${activeTradeSetup.symbol}`, 'system');
    } catch(e) {
      localStorage.removeItem('activeTradeSetup');
    }
  }
  
  setupUIListeners();
  updateAutoScalperUI();
  updateNextCandlePredictionUI();
  
  // Initial API and dashboard sync
  fetchHistory(currentInterval);
  fetchAndRenderHistory();
});
