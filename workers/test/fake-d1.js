export function createFakeD1() {
  return new FakeD1();
}

class FakeD1 {
  constructor() {
    this.aliases = [];
    this.emailLogs = [];
    this.nextAliasId = 1;
    this.nextLogId = 1;
  }

  prepare(sql) {
    return new FakeStmt(this, sql);
  }
}

class FakeStmt {
  constructor(db, sql) {
    this.db = db;
    this.sql = sql;
    this.binds = [];
  }

  bind(...args) {
    this.binds = args;
    return this;
  }

  async all() {
    const { results } = this._execute();
    return { results };
  }

  async first() {
    const { results } = this._execute();
    return results[0] || null;
  }

  async run() {
    const { changes } = this._execute();
    return { meta: { changes } };
  }

  _execute() {
    const sql = this.sql.trim();
    const lower = sql.toLowerCase();

    if (lower.startsWith('select') && lower.includes('from aliases')) {
      return { results: this._selectAliases(lower), changes: 0 };
    }

    if (lower.startsWith('select') && lower.includes('from email_logs')) {
      return { results: this._selectEmailLogs(lower), changes: 0 };
    }

    if (lower.startsWith('insert into aliases')) {
      return { results: [], changes: this._insertAlias() };
    }

    if (lower.startsWith('insert into email_logs')) {
      return { results: [], changes: this._insertEmailLog() };
    }

    if (lower.startsWith('update aliases')) {
      return { results: [], changes: this._updateAlias() };
    }

    if (lower.startsWith('delete from aliases')) {
      return { results: [], changes: this._deleteAlias() };
    }

    return { results: [], changes: 0 };
  }

  _selectAliases(lower) {
    if (lower.includes('where forward_to = ?')) {
      const forwardTo = this.binds[0];
      return this.db.aliases
        .filter((row) => row.forward_to === forwardTo)
        .sort((a, b) => a.address.localeCompare(b.address));
    }

    if (lower.includes('where address = ?')) {
      const address = this.binds[0];
      const found = this.db.aliases.find((row) => row.address === address);
      return found ? [found] : [];
    }

    return [...this.db.aliases].sort((a, b) => a.address.localeCompare(b.address));
  }

  _selectEmailLogs(lower) {
    let rows = [...this.db.emailLogs];
    let bindIndex = 0;

    if (lower.includes('where result = ?')) {
      const value = this.binds[bindIndex++];
      rows = rows.filter((row) => row.result === value);
    }

    if (lower.includes('where route = ?') || lower.includes('and route = ?')) {
      const value = this.binds[bindIndex++];
      rows = rows.filter((row) => row.route === value);
    }

    const limit = this.binds[this.binds.length - 1];
    rows.sort((a, b) => b.ts - a.ts || b.id - a.id);
    return rows.slice(0, limit);
  }

  _insertAlias() {
    const columns = this._getInsertColumns();
    const record = this._bindsToRecord(columns);
    const address = record.address;
    const forward_to = record.forward_to;
    const notes = record.notes ?? null;
    const created_at = record.created_at ?? Math.floor(Date.now() / 1000);
    const allow_plus = record.allow_plus ?? 1;
    const existing = this.db.aliases.find((row) => row.address === address);
    if (existing) return 0;

    this.db.aliases.push({
      id: this.db.nextAliasId++,
      address,
      forward_to,
      notes,
      created_at,
      allow_plus,
    });
    return 1;
  }

  _updateAlias() {
    const updateMatch = this.sql.match(/set\s+(.+)\s+where/i);
    if (!updateMatch) return 0;
    const fields = updateMatch[1]
      .split(',')
      .map((part) => part.trim().split('=')[0].trim());

    const whereAddress = this.binds[fields.length];
    const row = this.db.aliases.find((item) => item.address === whereAddress);
    if (!row) return 0;

    fields.forEach((field, idx) => {
      row[field] = this.binds[idx];
    });

    return 1;
  }

  _deleteAlias() {
    const address = this.binds[0];
    const index = this.db.aliases.findIndex((row) => row.address === address);
    if (index === -1) return 0;
    this.db.aliases.splice(index, 1);
    return 1;
  }

  _insertEmailLog() {
    const columns = this._getInsertColumns();
    const record = this._bindsToRecord(columns);
    this.db.emailLogs.push({
      id: this.db.nextLogId++,
      ts: record.ts ?? Math.floor(Date.now() / 1000),
      message_id: record.message_id ?? null,
      from_addr: record.from_addr ?? null,
      to_addr: record.to_addr ?? null,
      route: record.route ?? null,
      base_addr: record.base_addr ?? null,
      dest_addr: record.dest_addr ?? null,
      result: record.result ?? null,
      size_bytes: record.size_bytes ?? null,
      error: record.error ?? null,
    });

    return 1;
  }

  _getInsertColumns() {
    const match = this.sql.match(/insert\s+into\s+[^\s(]+\s*\(([^)]+)\)/i);
    if (!match) return [];
    return match[1].split(',').map((col) => col.trim());
  }

  _bindsToRecord(columns) {
    const record = {};
    columns.forEach((column, idx) => {
      record[column] = this.binds[idx];
    });
    return record;
  }
}
