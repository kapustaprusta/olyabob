-- name: LockStories :exec
LOCK TABLE stories IN SHARE ROW EXCLUSIVE MODE;

-- name: NextStoryNumber :one
SELECT (COALESCE(max(story_number), 0) + 1)::bigint AS next_number FROM stories;

-- name: CreateStory :exec
INSERT INTO stories (
    id, sender, recipient, title, message, photo_path, song_url, song_title,
    song_artist, voice_path, voice_duration_ms, signature, story_number
) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13);

-- name: SetExtraPhotos :exec
UPDATE stories SET extra_photo_paths = $2 WHERE id = $1;

-- name: StorySignature :one
SELECT signature, story_number FROM stories WHERE id = $1;

-- name: ListStories :many
SELECT id, story_number, sender, recipient, title, message, song_url, song_title, song_artist, voice_duration_ms,
       (1 + cardinality(extra_photo_paths))::integer AS photo_count
FROM stories
ORDER BY story_number;

-- name: StoryFiles :one
SELECT photo_path, extra_photo_paths, voice_path FROM stories WHERE id = $1;

-- name: PhotosAfter :many
SELECT story_number, photo_path, extra_photo_paths
FROM stories WHERE story_number > $1 ORDER BY story_number;
