const express = require('express');
const path = require('path');
const apiRoutes = require('./routes/api');
const { requireAuth, createDownloadTicket } = require('./auth');

const app = express();

// Ngrok warning bypass middleware
app.use((req, res, next) => {
  res.setHeader('ngrok-skip-browser-warning', 'true');
  next();
});

// The page itself holds no data and stays public; everything under /api requires auth
app.use(express.static(path.join(__dirname, '../public')));
app.use('/api', requireAuth, express.json());
app.post('/api/download-ticket', createDownloadTicket);
app.use('/api', apiRoutes);

// Health check endpoint for Docker & Monitoring
app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

module.exports = app;
