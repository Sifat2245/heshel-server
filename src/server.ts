import http from 'node:http';
import app from './app.js';
import { env } from './config/env.js';
import prisma from './lib/prisma.js';
import { initSocketServer } from './realtime/socket.js';
import { maintainAudioCalls } from './modules/messenger/audio-call.socket.js';

const port = env.PORT || 5000;
const httpServer = http.createServer(app);

const io = env.SOCKET_ENABLED ? initSocketServer(httpServer) : null;
const stopCallMaintenance = io ? maintainAudioCalls() : undefined;

httpServer.listen(port, () => {
  console.log(`[Hesheli Modular Server] running on http://localhost:${port}`);
});

let shuttingDown = false;
const shutdown = (signal: string) => {
  if (shuttingDown) return;
  shuttingDown = true;
  stopCallMaintenance?.();
  console.log(`[Hesheli Modular Server] received ${signal}, shutting down...`);
  const deadline = setTimeout(() => process.exit(1), 10_000).unref();
  const disconnectDatabase = async () => {
    try {
      await prisma.$disconnect();
      clearTimeout(deadline);
    } catch (error) {
      console.error('[Hesheli Modular Server] database shutdown failed', error);
      process.exitCode = 1;
    }
  };
  if (io) void io.close(disconnectDatabase);
  else httpServer.close(disconnectDatabase);
};

process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));

export default app;
