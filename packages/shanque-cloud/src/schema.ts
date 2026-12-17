export const schema = [
  'users(id TEXT PRIMARY KEY, name TEXT UNIQUE, guest INTEGER, salt TEXT, verifier TEXT)',
  'sessions(hash TEXT PRIMARY KEY, uid TEXT REFERENCES users(id), expires BIGINT)',
  'saves(uid TEXT REFERENCES users(id), slot TEXT, rev INTEGER, stamp BIGINT, payload TEXT, PRIMARY KEY(uid,slot))',
  "profiles(uid TEXT PRIMARY KEY REFERENCES users(id), nickname TEXT, avatar TEXT)",
  'scores(game TEXT, board TEXT, uid TEXT REFERENCES users(id), score BIGINT, PRIMARY KEY(game,board,uid))',
  'counters(game TEXT, metric TEXT, uid TEXT REFERENCES users(id), amount BIGINT, PRIMARY KEY(game,metric,uid))',
  'badges(game TEXT, badge TEXT, uid TEXT REFERENCES users(id), stamp BIGINT, PRIMARY KEY(game,badge,uid))',
  'visits(game TEXT, uid TEXT REFERENCES users(id), day TEXT, PRIMARY KEY(game,uid,day))',
  'contacts(sender TEXT REFERENCES users(id), receiver TEXT REFERENCES users(id), PRIMARY KEY(sender,receiver))',
];

export function pgStatement(sql: string) {
  let n = 0;
  return sql.replace(/\b(users|sessions|saves|profiles|scores|counters|badges|contacts|visits)\b/g, 'shanque.$1')
    .replace(/\?/g, () => '$' + ++n);
}
