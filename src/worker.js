// Cloudflare Workers 진입점: /api/* 는 서버 기능으로, 나머지는 public/ 화면 파일로 보내요.
import { handle } from './app.js';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      return handle({ request, env, waitUntil: p => ctx.waitUntil(p) });
    }
    return env.ASSETS.fetch(request);
  }
};
