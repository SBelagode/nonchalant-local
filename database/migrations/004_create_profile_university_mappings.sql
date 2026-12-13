-- Migration: Create profile_university_mappings table
-- Description: Many-to-many relationship between profiles and universities
--              Allows users to be associated with multiple universities

CREATE TABLE profile_university_mappings (
  id SERIAL PRIMARY KEY,
  profile_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  university_id INTEGER NOT NULL REFERENCES universities(id) ON DELETE RESTRICT,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  
  -- Prevent duplicate mappings
  UNIQUE(profile_id, university_id)
);

-- Add indexes for common queries
CREATE INDEX idx_profile_university_mappings_profile_id ON profile_university_mappings(profile_id);
CREATE INDEX idx_profile_university_mappings_university_id ON profile_university_mappings(university_id);
