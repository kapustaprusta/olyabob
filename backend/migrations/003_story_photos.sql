-- +goose Up
-- The original photo remains the first slide and the album thumbnail.
ALTER TABLE stories
    ADD COLUMN extra_photo_paths text[] NOT NULL DEFAULT '{}'
    CHECK (cardinality(extra_photo_paths) <= 9);

-- +goose Down
ALTER TABLE stories DROP COLUMN extra_photo_paths;
