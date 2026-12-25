// D1 相容層：以 node:sqlite 執行實際 migrations，供整合測試與本機開發使用。
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';

export function createD1(root) {
  const db = new DatabaseSync(':memory:');
  const dir = root + '/migrations';
  for (const f of readdirSync(dir).sort()) db.exec(readFileSync(dir + '/' + f, 'utf8'));

  function prepare(sql) {
    let args = [];
    const stmt = {
      bind(...a) { args = a; return stmt; },
      async run() { const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes) } }; },
      async first() { return db.prepare(sql).get(...args) || null; },
      async all() { return { results: db.prepare(sql).all(...args) }; }
    };
    return stmt;
  }
  return {
    raw: db,
    prepare,
    // D1 batch 為單一交易
    async batch(stmts) {
      db.exec('BEGIN');
      try {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        db.exec('COMMIT');
        return out;
      } catch (e) { db.exec('ROLLBACK'); throw e; }
    }
  };
}
