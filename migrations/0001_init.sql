-- LIFE OS 데이터: 이메일(소문자)마다 한 행. data = DB JSON, prev_data = 직전 판.
CREATE TABLE IF NOT EXISTS dbs (
  email TEXT PRIMARY KEY,
  rev INTEGER NOT NULL,
  data TEXT NOT NULL,
  prev_data TEXT,
  updated_at TEXT NOT NULL
);
