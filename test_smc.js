// Offline SMC calculations unit tests
const fs = require('fs');
const path = require('path');

// Extract calculateSMC function from app.js to run offline in Node environment
const appJsPath = path.join(__dirname, 'app.js');
const appJsContent = fs.readFileSync(appJsPath, 'utf8');

// Simple stub for browser objects that app.js references globally
global.LightweightCharts = {};
global.window = {};
global.document = {
  getElementById: () => null,
  querySelector: () => null,
  addEventListener: () => null
};
global.localStorage = {
  getItem: () => null,
  setItem: () => null,
  removeItem: () => null
};
global.Notification = {
  permission: 'default'
};
global.lucide = {
  createImages: () => null
};

// Evaluate the app.js code so the functions are loaded in global scope
try {
  eval(appJsContent);
} catch (e) {
  // Ignore errors about DOM elements or other browser-specific setups during initial file loading
  console.log("Stubs set up. Parsing functions...");
}

// Ensure calculateSMC is defined
if (typeof calculateSMC !== 'function') {
  console.error("❌ ERROR: calculateSMC function not found in app.js!");
  process.exit(1);
}

console.log("=================================================");
console.log("   RUNNING AUTOMATED SMC CALCULATIONS TESTS      ");
console.log("=================================================");

// Mock Candle Generator
function generateMockCandles(count = 100) {
  const candles = [];
  let basePrice = 2000.0;
  
  for (let i = 0; i < count; i++) {
    const time = Math.floor(Date.now() / 1000) - (count - i) * 60;
    // Generate gentle waves to create swing pivots
    const wave = Math.sin(i / 5) * 20; 
    const open = basePrice + wave;
    const close = basePrice + Math.sin((i + 1) / 5) * 20;
    const high = Math.max(open, close) + 2.0;
    const low = Math.min(open, close) - 2.0;
    
    candles.push({ time, open, high, low, close });
  }
  return candles;
}

// Test 1: Simple execution
try {
  const candles = generateMockCandles(100);
  const result = calculateSMC(candles);
  
  if (result && Array.isArray(result.swingHighs) && Array.isArray(result.swingLows)) {
    console.log(`✅ TEST 1 PASSED: SMC calculated successfully. Detects ${result.swingHighs.length} swing highs and ${result.swingLows.length} swing lows.`);
  } else {
    throw new Error("SMC calculation returned null or invalid fields");
  }
} catch (e) {
  console.error("❌ TEST 1 FAILED:", e.message);
  process.exit(1);
}

// Test 2: FVG Imbalance Detection
try {
  const candles = generateMockCandles(30);
  // Inject a massive bullish gap on candles 10, 11, 12
  // C1 (idx 10): High = 2010
  // C2 (idx 11): Gap candle
  // C3 (idx 12): Low = 2020
  // Since C3.low > C1.high, it is a Bullish FVG
  candles[10].high = 2010;
  candles[10].close = 2008;
  candles[11].open = 2011;
  candles[11].close = 2019;
  candles[12].low = 2020;
  candles[12].open = 2021;
  
  const result = calculateSMC(candles);
  const activeFVGs = result.activeFVGs.filter(f => f.active);
  
  if (activeFVGs.some(f => f.type === 'bullish' && f.bottom === 2010 && f.top === 2020)) {
    console.log("✅ TEST 2 PASSED: Successfully detected Bullish Fair Value Gap (FVG) imbalance.");
  } else {
    console.log("Active FVGs: ", activeFVGs);
    throw new Error("Did not detect expected Bullish FVG at 2010-2020");
  }
} catch (e) {
  console.error("❌ TEST 2 FAILED:", e.message);
  process.exit(1);
}

// Test 3: Liquidity Sweep Detection
try {
  const candles = generateMockCandles(50);
  // Setup a key swing low pivot at index 15
  candles[14] = { open: 2010, high: 2012, low: 2008, close: 2009, time: 1000 + 14 };
  candles[15] = { open: 2009, high: 2011, low: 2000, close: 2005, time: 1000 + 15 }; // Pivot Low at 2000
  candles[16] = { open: 2005, high: 2008, low: 2004, close: 2007, time: 1000 + 16 };
  candles[17] = { open: 2007, high: 2009, low: 2006, close: 2008, time: 1000 + 17 };
  candles[18] = { open: 2008, high: 2012, low: 2007, close: 2011, time: 1000 + 18 };

  // Sweep candle at index 25
  // Low sweeps below pivot low 2000 to 1997, but close is above pivot at 2002
  candles[25] = { open: 2003, high: 2006, low: 1997, close: 2002, time: 1000 + 25 };
  
  const result = calculateSMC(candles);
  
  if (result.liquiditySweeps.some(s => s.type === 'bullish' && s.price === 2000)) {
    console.log("✅ TEST 3 PASSED: Successfully detected Bullish Liquidity Sweep (stop hunt).");
  } else {
    console.log("Detected Sweeps: ", result.liquiditySweeps);
    throw new Error("Did not detect expected Bullish Liquidity Sweep at $2000");
  }
} catch (e) {
  console.error("❌ TEST 3 FAILED:", e.message);
  process.exit(1);
}

console.log("\n🎉 ALL OFFLINE SMC ENGINE TESTS COMPLETED SUCCESSFULLY! 🎉");
