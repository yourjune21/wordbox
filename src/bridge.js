// 시트 안의 앱스크립트(public/bridge.gs)를 통해 시트를 읽고 쓰는 도우미
// src/google.js 의 Sheets 와 같은 함수 이름을 써서 app.js 는 그대로 동작해요.
import { AppError } from './google.js';

export function isBridgeUrl(u) {
  return /^https:\/\/script\.google\.com\/macros\/(a\/[^/]+\/)?s\/[A-Za-z0-9_-]{20,}\/(exec|dev)$/.test(String(u || '').trim());
}

export class BridgeSheets {
  constructor(url, secret) {
    this.endpoint = String(url).trim();
    this.secret = secret || '';
    this.id = this.endpoint.split('/s/')[1].split('/')[0];
    this.url = '';
  }

  async call(op, args) {
    let r;
    try {
      r = await fetch(this.endpoint, {
        method: 'POST',
        headers: { 'content-type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ op, args: args || {}, secret: this.secret }),
        redirect: 'follow',
        signal: AbortSignal.timeout(30000)
      });
    } catch (e) {
      throw new AppError('BRIDGE', '시트 연결 스크립트에 연결하지 못했어요: ' + e.message, 502);
    }
    const text = await r.text();
    let j;
    try { j = JSON.parse(text); } catch (e) {
      const login = /accounts\.google\.com|<html/i.test(text);
      throw new AppError('BRIDGE', login
        ? '시트 연결 스크립트에 접근할 수 없어요. 배포할 때 "액세스 권한이 있는 사용자: 모든 사용자"로 했는지, 웹 앱 URL(…/exec)이 맞는지 확인해 주세요.'
        : '시트 연결 스크립트가 이상한 응답을 보냈어요 (' + r.status + ').', 502);
    }
    if (!j.ok) throw new AppError(j.error || 'BRIDGE', j.message || '시트 연결 스크립트 오류', j.error === 'BAD_SECRET' ? 403 : 502);
    if (j.url) this.url = j.url;
    return j.result;
  }

  ping(claim) { return this.call('ping', claim ? { claim } : {}); }
  meta() { return this.call('meta'); }
  batchGet(ranges) { return this.call('batchGet', { ranges }); }
  updateMany(data) { return data.length ? this.call('updateMany', { data }) : Promise.resolve(); }
  append(tab, rows) { return rows.length ? this.call('append', { tab, rows }) : Promise.resolve(); }
  batchUpdate(requests) { return requests.length ? this.call('batchUpdate', { requests }) : Promise.resolve({ replies: [] }); }
  many(ops) {
    ops = ops.filter(o => !(o.args && ((o.args.data && !o.args.data.length) || (o.args.rows && !o.args.rows.length))));
    return ops.length ? this.call('many', { ops }) : Promise.resolve([]);
  }
}
