import cors from '@fastify/cors';
import type { FastifyInstance } from 'fastify';

export async function registerCors(app: FastifyInstance, origins: string[]) {
  await app.register(cors, {
    origin(origin, callback) {
      callback(null, origin !== undefined && origins.includes(origin));
    },
    methods: ['GET', 'HEAD'],
    allowedHeaders: ['Content-Type'],
    credentials: false,
    strictPreflight: true,
  });
}
