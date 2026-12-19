'use strict';
const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: false }, maxHttpBufferSize: 1e5 });
const PORT = Number(process.env.PORT) || 10000;
const boards = new Map();
const maxRows = 30;
const cleanText = (value, max = 32) => String(value || '').replace(/[<>\u0000-\u001f]/g, '').trim().slice(0, max) || 'Player';
const validKey = value => typeof value === 'string' && /^[a-zA-Z0-9:_-]{1,120}$/.test(value);

app.disable('x-powered-by');
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));
app.get('/health', (_req, res) => res.status(200).json({ ok: true, service: 'beatdrop-rhythm' }));
app.get('/api/status', (_req, res) => res.json({ ok: true, online: io.engine.clientsCount, boards: boards.size }));

io.on('connection', socket => {
  socket.data.name = 'Player';
  socket.data.trackKey = '';
  socket.data.lastGhostAt = 0;

  socket.on('register', payload => {
    socket.data.name = cleanText(payload && payload.name);
    socket.emit('registered', { name: socket.data.name });
  });

  socket.on('join-track', key => {
    if (!validKey(key)) return;
    if (socket.data.trackKey) socket.leave(`track:${socket.data.trackKey}`);
    socket.data.trackKey = key;
    socket.join(`track:${key}`);
    const board = boards.get(key) || [];
    socket.emit('ranking-update', board);
    socket.to(`track:${key}`).emit('racer-joined', { id: socket.id, name: socket.data.name });
  });

  socket.on('submit-score', payload => {
    const key = payload && payload.trackKey;
    const score = Number(payload && payload.score);
    const accuracy = Number(payload && payload.accuracy);
    if (!validKey(key) || !Number.isFinite(score) || score < 0 || score > 10000000) return;
    const entry = {
      name: cleanText(payload.name || socket.data.name),
      score: Math.round(score),
      accuracy: Number.isFinite(accuracy) ? Math.max(0, Math.min(100, accuracy)) : 0,
      combo: Math.max(0, Math.min(100000, Math.round(Number(payload.combo) || 0))),
      at: Date.now()
    };
    const rows = boards.get(key) || [];
    const previous = rows.findIndex(row => row.name.toLowerCase() === entry.name.toLowerCase());
    if (previous >= 0 && rows[previous].score >= entry.score) return socket.emit('ranking-update', rows);
    if (previous >= 0) rows.splice(previous, 1);
    rows.push(entry);
    rows.sort((a, b) => b.score - a.score || b.accuracy - a.accuracy || b.combo - a.combo);
    boards.set(key, rows.slice(0, maxRows));
    io.to(`track:${key}`).emit('ranking-update', boards.get(key));
  });

  socket.on('ghost-update', payload => {
    const key = payload && payload.trackKey;
    const now = Date.now();
    if (!validKey(key) || key !== socket.data.trackKey || now - socket.data.lastGhostAt < 450) return;
    socket.data.lastGhostAt = now;
    socket.to(`track:${key}`).emit('ghost-update', {
      id: socket.id,
      name: cleanText(payload.name || socket.data.name),
      score: Math.max(0, Math.min(10000000, Math.round(Number(payload.score) || 0))),
      combo: Math.max(0, Math.min(100000, Math.round(Number(payload.combo) || 0))),
      time: Math.max(0, Math.min(86400, Number(payload.time) || 0)),
      state: cleanText(payload.state || 'playing', 12)
    });
  });

  socket.on('disconnect', () => {
    if (socket.data.trackKey) socket.to(`track:${socket.data.trackKey}`).emit('racer-left', { id: socket.id });
  });
});

server.listen(PORT, '0.0.0.0', () => console.log(`BEAT DROP listening on ${PORT}`));