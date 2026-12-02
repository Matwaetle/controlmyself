-- AI(MCP) 열쇠: 원문은 저장하지 않고 SHA-256 hex만. 설계 docs/ai-mcp.md
CREATE TABLE IF NOT EXISTS ai_tokens (
  hash TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  label TEXT,
  created_at TEXT NOT NULL,
  last_used_at TEXT
);
