// 모든 /api/* 요청을 src/app.js 로 넘겨요 (Cloudflare Pages Functions)
import { handle } from '../../src/app.js';

export const onRequest = context => handle(context);
