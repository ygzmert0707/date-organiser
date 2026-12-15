import setupSchema from 'asset:setup-schema';
import removeDailyAiLimits from 'asset:remove-daily-ai-limits';
import { serveAssets } from '../worker/index';
import { routeNative, type NativeEnvironment } from './routes';
import { runSchedulerTool } from './scheduled';

export default {
  async fetch(request: Request, env: NativeEnvironment): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/mcp') return runSchedulerTool(request, env);
    if (url.pathname === '/api/native/schema' && request.method === 'GET') {
      return new Response(setupSchema, {
        headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' },
      });
    }
    if (url.pathname === '/api/native/remove-daily-ai-limits' && request.method === 'GET') {
      return new Response(removeDailyAiLimits, {
        headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' },
      });
    }
    return await routeNative(request, env) ?? serveAssets(request);
  },
};
