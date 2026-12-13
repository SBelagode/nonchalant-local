-- Migration: Create profile_dorm_mappings table
-- Description: Many-to-many relationship between profiles and dorms
--              Allows users to have multiple dorm affiliations (e.g., historical residences)

CREATE TABLE profile_dorm_mappings (
  id SERIAL PRIMARY KEY,
  profile_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  dorm_id INTEGER NOT NULL REFERENCES dorms(id) ON DELETE RESTRICT,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  
  -- Prevent duplicate mappings
  UNIQUE(profile_id, dorm_id)
);

-- Add indexes for common queries (for speed)
CREATE INDEX idx_profile_dorm_mappings_profile_id ON profile_dorm_mappings(profile_id);
CREATE INDEX idx_profile_dorm_mappings_dorm_id ON profile_dorm_mappings(dorm_id);
