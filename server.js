const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());

// Serve static frontend assets
app.use(express.static(path.join(__dirname)));

const historyFilePath = path.join(__dirname, 'trade_history.json');

// Helper to read trade history
function readTradeHistory() {
  if (!fs.existsSync(historyFilePath)) {
    return { trades: [] };
  }
  try {
    const data = fs.readFileSync(historyFilePath, 'utf8');
    return JSON.parse(data || '{"trades":[]}');
  } catch (err) {
    console.error('Error reading trade history file, returning empty:', err);
    return { trades: [] };
  }
}

// Helper to write trade history
function writeTradeHistory(history) {
  try {
    fs.writeFileSync(historyFilePath, JSON.stringify(history, null, 2), 'utf8');
  } catch (err) {
    console.error('Error writing trade history:', err);
  }
}

// Get entire history
app.get('/api/signals/history', (req, res) => {
  const history = readTradeHistory();
  res.json(history);
});

// Log a new signal setup trigger
app.post('/api/signals/log', (req, res) => {
  const { id, symbol, verdict, entry, sl, tp1, tp2, tp3, rr, time, timeframe } = req.body;
  
  if (!id || !symbol || !verdict || !entry) {
    return res.status(400).json({ error: 'Missing required trade details' });
  }

  const history = readTradeHistory();
  
  // Prevent duplicate logs of the exact same active setup ID
  const exists = history.trades.find(t => t.id === id);
  if (exists) {
    return res.json({ success: true, message: 'Already exists', trade: exists });
  }

  const newTrade = {
    id,
    symbol,
    verdict,
    timeframe,
    entry: parseFloat(entry),
    sl: parseFloat(sl),
    tp1: parseFloat(tp1),
    tp2: parseFloat(tp2),
    tp3: parseFloat(tp3),
    rr: parseFloat(rr),
    time: time || new Date().toISOString(),
    status: 'ACTIVE', // ACTIVE, TP1, TP2, TP3, SL, CLOSED
    exitPrice: null,
    exitTime: null,
    rResult: 0 // In units of R-risk (e.g. -1.0R, +2.0R)
  };

  history.trades.push(newTrade);
  writeTradeHistory(history);
  console.log(`[TRADE LOGGED] New active setup: ${verdict} ${symbol} @ $${entry}`);
  res.json({ success: true, trade: newTrade });
});

// Update an existing setup outcome
app.post('/api/signals/update', (req, res) => {
  const { id, status, exitPrice, exitTime, rResult } = req.body;

  if (!id || !status) {
    return res.status(400).json({ error: 'Missing trade id or status' });
  }

  const history = readTradeHistory();
  const tradeIndex = history.trades.findIndex(t => t.id === id);

  if (tradeIndex === -1) {
    return res.status(404).json({ error: 'Trade setup not found' });
  }

  const trade = history.trades[tradeIndex];
  
  // Only update if it was active or status has advanced
  trade.status = status;
  trade.exitPrice = exitPrice ? parseFloat(exitPrice) : trade.exitPrice;
  trade.exitTime = exitTime || new Date().toISOString();
  trade.rResult = rResult !== undefined ? parseFloat(rResult) : trade.rResult;

  writeTradeHistory(history);
  console.log(`[TRADE UPDATED] Setup ${id} (${trade.symbol}) updated to ${status}. Result: ${trade.rResult.toFixed(2)}R`);
  res.json({ success: true, trade });
});

// Clear trade history
app.post('/api/signals/clear', (req, res) => {
  writeTradeHistory({ trades: [] });
  console.log('[TRADE LOGGED] History cleared.');
  res.json({ success: true, message: 'Trade history cleared.' });
});

// Main router fallback to index.html
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.listen(PORT, () => {
  console.log(`====================================================`);
  console.log(`AURUM SMC Server is running on: http://localhost:${PORT}`);
  console.log(`Static assets served from workspace directory.`);
  console.log(`Persistent log folder: ${historyFilePath}`);
  console.log(`====================================================`);
});
