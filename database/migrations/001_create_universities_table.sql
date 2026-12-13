-- Migration: Create universities table
-- Description: Stores university information to support multi-university expansion

CREATE TABLE universities (
  id SERIAL PRIMARY KEY,
  name VARCHAR(200) NOT NULL,  -- e.g., "Columbia University"
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(), -- since we're executing SQL, we need to explicitly state these
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Add index for common queries (just for speed)
CREATE INDEX idx_universities_name ON universities(name);

-- Insert initial data: Columbia University and Barnard College
INSERT INTO universities (name) 
VALUES 
  ('Columbia University'),
  ('Barnard College');

