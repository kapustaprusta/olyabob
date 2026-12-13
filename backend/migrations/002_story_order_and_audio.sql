-- +goose Up
ALTER TABLE stories
    ADD COLUMN signature bytea,
    ADD COLUMN story_number bigint,
    DROP CONSTRAINT stories_check,
    ADD CONSTRAINT stories_audio CHECK (
        (song_url IS NOT NULL AND voice_path IS NULL AND voice_duration_ms IS NULL)
        OR
        (song_url IS NULL AND song_title IS NULL AND song_artist IS NULL AND (
            (voice_path IS NULL AND voice_duration_ms IS NULL)
            OR (voice_path IS NOT NULL AND voice_duration_ms IS NOT NULL AND voice_duration_ms >= 0)
        ))
    );

WITH numbered AS (
    SELECT id, row_number() OVER (ORDER BY created_at, id) AS position
    FROM stories
)
UPDATE stories SET story_number = numbered.position
FROM numbered WHERE stories.id = numbered.id;

ALTER TABLE stories
    ALTER COLUMN story_number SET NOT NULL,
    ADD UNIQUE (story_number),
    ADD CHECK (story_number > 0);

-- +goose Down
-- Keep any silent stories that were added while the new schema was active.
ALTER TABLE stories
    DROP COLUMN signature,
    DROP COLUMN story_number,
    DROP CONSTRAINT stories_audio,
    ADD CONSTRAINT stories_check CHECK (
        (song_url IS NOT NULL AND voice_path IS NULL AND voice_duration_ms IS NULL)
        OR
        (song_url IS NULL AND song_title IS NULL AND song_artist IS NULL
            AND voice_path IS NOT NULL AND voice_duration_ms IS NOT NULL AND voice_duration_ms >= 0)
    ) NOT VALID;
