// Minimal loopback contract for HomeBot integration tests. No audio or library access.
const http = require('node:http');

exports.createRadioServer = function createRadioServer() {
  const state = { stationName: 'Nuvu Radio', channels: ['one', 'two', 'three', 'four'], tracks: [] };
  const health = { ok: true, tracks: state.tracks.length, channels: state.channels.length };
  const server = http.createServer((req, res) => {
    const data = req.url === '/api/health' ? health : req.url === '/api/state' ? state : null;
    res.writeHead(data ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data));
  });
  return { server, engine: { getPublicSnapshot: () => state } };
};
