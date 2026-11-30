declare module '../dist-server/server.mjs' {
  import type { Express } from 'express';
  export function createApp(): Promise<Express>;
}
