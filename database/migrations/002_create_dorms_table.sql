-- Migration: Create dorms table
-- Description: Stores dorm information, normalized by university

CREATE TABLE dorms (
  id SERIAL PRIMARY KEY,
  university_id INTEGER NOT NULL REFERENCES universities(id) ON DELETE RESTRICT,
  short_name VARCHAR(50) NOT NULL,  -- short name like 'EC', 'JJ'
  full_name VARCHAR(200) NOT NULL,  -- full name like 'East Campus', 'John Jay Hall'
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Add indexes for common queries (for speed)
CREATE INDEX idx_dorms_university_id ON dorms(university_id);

-- Note: Dorm data is seeded separately via the seed-dorms.ts script
-- which reads from database/seeds/columbia-dorms.json