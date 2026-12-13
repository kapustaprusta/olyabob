-- +goose Up
CREATE TABLE stories (
    id uuid PRIMARY KEY,
    created_at timestamptz NOT NULL DEFAULT now(),
    sender text NOT NULL,
    recipient text NOT NULL,
    title text NOT NULL,
    message text NOT NULL,
    photo_path text NOT NULL,
    song_url text,
    song_title text,
    song_artist text,
    voice_path text,
    voice_duration_ms integer,
    CHECK (
        (song_url IS NOT NULL AND voice_path IS NULL AND voice_duration_ms IS NULL)
        OR
        (song_url IS NULL AND song_title IS NULL AND song_artist IS NULL
            AND voice_path IS NOT NULL AND voice_duration_ms IS NOT NULL AND voice_duration_ms >= 0)
    )
);

-- +goose Down
DROP TABLE stories;
